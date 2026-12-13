import { Button } from 'antd';
import { useState } from 'react';
import { useStudio, variation, Country, Panel, Field, CopyText } from './common.js';
import { shopCodes, shops } from './store/model.js';

export function Mapping({ sku }: { sku: string }) {
  const [visible, show] = useState(false);
  const { shopping, choose, go, plans, state } = useStudio();
  const plan = plans.find((p) => p.variations.some((v) => v.sku === sku));
  const shop = shopCodes.find((key) => plan && variation(plan, key)?.sku === sku);
  if (!plan || !shop) return null;
  const option = variation(plan, shop)!;
  return (
    <div>
      <Button type="link" size="small" onClick={() => show(true)}>
        View mapping
      </Button>
      {visible && (
        <div className="demo-surface">
          <Panel
            wide
            title="Variation mapping"
            close={() => show(false)}
            foot={
              <button
                className="btn primary"
                disabled={!option.price || !option.listed}
                onClick={() => {
                  shopping.switchShop(shop);
                  shopping.quantity(1);
                  shopping.review(undefined);
                  choose(plan);
                  go('product');
                }}
              >
                View in store →
              </button>
            }
          >
            <Country p={plan} />
            <dl>
              <Field name="Seller SKU">
                <CopyText text={sku} />
              </Field>
              <Field name="Provider product">
                <CopyText text={plan.code} />
              </Field>
              <Field name="Provider cost">USD {plan.usd}</Field>
              <Field name="Exchange rate">{state.fx} MYR / USD</Field>
              <Field name="Default markup">{state.markup}×</Field>
              <Field name="Channel price">{option.listed && option.price ? 'RM ' + option.price : 'Unavailable'}</Field>
            </dl>
            <h3>Channel mapping</h3>
            <dl>
              {shopCodes.map((key) => (
                <Field key={key} name={shops[key].title}>
                  {variation(plan, key)?.listing}
                </Field>
              ))}
            </dl>
          </Panel>
        </div>
      )}
    </div>
  );
}
