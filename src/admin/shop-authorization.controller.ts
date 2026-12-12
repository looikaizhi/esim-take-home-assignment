import { BadRequestException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { LazadaTokens } from '../channels/lazada/lazada-tokens.js';
import { PlatformRefused } from '../channels/platform-refused.js';
import { ShopRefused } from '../channels/shop-tokens.js';
import { ShopeeTokens } from '../channels/shopee/shopee-tokens.js';
import type { Shop } from '../generated/prisma/client.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { AdminGuard } from './admin.guard.js';
import { AdminSessions } from './admin-sessions.js';

/** The seller has this long to authorize us before the link stops working. */
const STATE_LASTS_MS = 30 * 60 * 1000;
const BACK = { SHOPEE: '/admin/shopee/authorized', LAZADA: '/admin/lazada/authorized' };
const NAMES = { SHOPEE: 'Shopee', LAZADA: 'Lazada' };

interface HttpResponse {
  redirect(url: string): void;
  type(type: string): void;
  status(code: number): HttpResponse;
  send(body: string): void;
}

/**
 * Connects a Shopee or Lazada shop: the admin goes to the platform to authorize us, as its seller,
 * and the platform sends them back here with a code that we exchange for the shop's tokens. Coming
 * from the platform, the browser does not send the admin's cookie, which is for our own pages only:
 * the state we signed, which names the shop and ends in 30 minutes, is what shows that an admin
 * started it.
 */
@Controller('admin')
export class ShopAuthorizationController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly clock: Clock,
    private readonly sessions: AdminSessions,
    private readonly shopee: ShopeeTokens,
    private readonly lazada: LazadaTokens,
  ) {}

  /** Where to authorize us. The state says which of our shops, and comes back signed. */
  @Post('api/shops/:id/authorize')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  async authorize(@Param('id') id: string): Promise<{ url: string }> {
    const shop = await this.database.shop.findUnique({ where: { id } });
    if (!shop) throw new NotFoundException(`There is no shop ${id}`);
    if (shop.channel === 'WEBSITE') throw new BadRequestException(`Shop ${shop.code} is not on a marketplace`);
    const state = this.sessions.seal(`${shop.id}.${this.clock.now().getTime() + STATE_LASTS_MS}`);
    const back = this.config.publicUrl + BACK[shop.channel];
    return { url: shop.channel === 'SHOPEE' ? this.shopee.authorizationUrl(back, state) : this.lazada.authorizationUrl(back, state) };
  }

  @Get('shopee/authorized')
  async shopeeAuthorized(@Query() query: unknown, @Res() response: HttpResponse): Promise<void> {
    await this.connect('SHOPEE', this.shopee.returnFromAuthorization(query), response, (shop, back) => this.shopee.authorize(shop, back.code, back.shopeeShopId));
  }

  @Get('lazada/authorized')
  async lazadaAuthorized(@Query() query: unknown, @Res() response: HttpResponse): Promise<void> {
    await this.connect('LAZADA', this.lazada.returnFromAuthorization(query), response, (shop, back) => this.lazada.authorize(shop, back.code));
  }

  /** Connects the shop the platform's answer is for: `back`, or null when it is not a proper answer. */
  private async connect<Back extends { state: string }>(
    channel: 'SHOPEE' | 'LAZADA',
    back: Back | null,
    response: HttpResponse,
    authorize: (shop: Shop, back: Back) => Promise<void>,
  ): Promise<void> {
    const fail = (why: string) => {
      response.status(400).type('html');
      response.send(`<!doctype html><title>Not authorized</title><p>${escapeHtml(why)}</p><p><a href="/admin/">Back to the admin pages</a></p>`);
    };
    const platform = NAMES[channel];
    if (!back) return fail(`${platform} did not send what it should have.`);
    const [shopId, ends] = (this.sessions.unseal(back.state) ?? '').split('.');
    if (!shopId || !(Number(ends) > this.clock.now().getTime())) return fail('This link is too old, or not ours: start again from the to-do list.');
    const shop = await this.database.shop.findUnique({ where: { id: shopId } });
    if (shop?.channel !== channel) return fail(`That ${platform} shop is gone.`);
    try {
      await authorize(shop, back);
    } catch (error) {
      // Our own refusal says why; the platform's error is named by its code only.
      const why = error instanceof ShopRefused ? error.message : error instanceof PlatformRefused ? `${platform} refused (${error.code})` : `${platform} could not be reached`;
      return fail(`${shop.name} is not connected: ${why}.`);
    }
    response.redirect('/admin/#/todo');
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
