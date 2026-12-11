import { Controller, Get, HttpCode, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ShopeeRefused } from '../channels/shopee/shopee-api.js';
import { ShopeeTokens, ShopRefused } from '../channels/shopee/shopee-tokens.js';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { AdminGuard } from './admin.guard.js';
import { AdminSessions } from './admin-sessions.js';

/** The seller has this long to authorize us before the link stops working. */
const STATE_LASTS_MS = 30 * 60 * 1000;
const BACK = '/admin/shopee/authorized';

interface HttpResponse {
  redirect(url: string): void;
  type(type: string): void;
  status(code: number): HttpResponse;
  send(body: string): void;
}

/**
 * Connects a Shopee shop: the admin goes to Shopee to authorize us, as its seller, and Shopee sends
 * them back here with a code that we exchange for the shop's tokens. Coming from Shopee, the browser
 * does not send the admin's cookie, which is for our own pages only: the state we signed, which
 * names the shop and ends in 30 minutes, is what shows that an admin started it.
 */
@Controller('admin')
export class ShopAuthorizationController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly clock: Clock,
    private readonly sessions: AdminSessions,
    private readonly tokens: ShopeeTokens,
  ) {}

  /** Where to authorize us. The state says which of our shops, and comes back signed. */
  @Post('api/shops/:id/authorize')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  async authorize(@Param('id') id: string): Promise<{ url: string }> {
    const shop = await this.database.shop.findUniqueOrThrow({ where: { id } });
    if (shop.channel !== 'SHOPEE') throw new Error(`Shop ${shop.code} is not on Shopee`);
    const state = this.sessions.seal(`${shop.id}.${this.clock.now().getTime() + STATE_LASTS_MS}`);
    return { url: this.tokens.authorizationUrl(this.config.publicUrl + BACK, state) };
  }

  @Get('shopee/authorized')
  async authorized(@Query() query: unknown, @Res() response: HttpResponse): Promise<void> {
    const fail = (why: string) => {
      response.status(400).type('html');
      response.send(`<!doctype html><title>Not authorized</title><p>${escapeHtml(why)}</p><p><a href="/admin/">Back to the admin pages</a></p>`);
    };
    const back = this.tokens.returnFromAuthorization(query);
    if (!back) return fail('Shopee did not send what it should have.');
    const [shopId, ends] = (this.sessions.unseal(back.state) ?? '').split('.');
    if (!shopId || !(Number(ends) > this.clock.now().getTime())) return fail('This link is too old, or not ours: start again from the to-do list.');
    const shop = await this.database.shop.findUnique({ where: { id: shopId } });
    if (!shop) return fail('That shop is gone.');
    try {
      await this.tokens.authorize(shop, back.code, back.shopeeShopId);
    } catch (error) {
      // Our own refusal says why; Shopee's error is named by its code only.
      const why = error instanceof ShopRefused ? error.message : error instanceof ShopeeRefused ? `Shopee refused (${error.code})` : 'Shopee could not be reached';
      return fail(`${shop.name} is not connected: ${why}.`);
    }
    response.redirect('/admin/#/todo');
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
