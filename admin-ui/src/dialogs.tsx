import { Form, Input, Modal, Select } from 'antd';
import { useState } from 'react';
import type { ProductOption, ProviderRefundDetail } from '../../src/admin/api.js';
import { post, useLoad } from './client.js';
import { go } from './route.js';
import { useAct } from './act.js';
import { pathOf } from './provider-refunds.js';

interface DialogProps {
  onClose: () => void;
  reload: () => Promise<void>;
}

/** Picks the product to buy: for a card that failed, or an item whose SKU we do not know. */
export function ProductDialog({ title, path, onClose, reload }: DialogProps & { title: string; path: string }) {
  const products = useLoad<ProductOption[]>('products');
  const [productCode, setProductCode] = useState<string>();
  const [busy, setBusy] = useState(false);
  const act = useAct(reload);

  const buy = async () => {
    setBusy(true);
    if (await act(() => post(path, { productCode }), 'It will be bought in a moment')) onClose();
    setBusy(false);
  };
  return (
    <Modal open title={title} okText="Buy this" okButtonProps={{ disabled: !productCode }} confirmLoading={busy} onOk={() => void buy()} onCancel={onClose}>
      <Select
        style={{ width: '100%' }}
        placeholder="Search for a plan, such as China 1GB"
        loading={products.loading}
        showSearch={{ optionFilterProp: 'label' }}
        options={products.data?.map((product) => ({ value: product.productCode, label: `${product.plan} (USD ${product.netPriceUsd})` }))}
        onChange={setProductCode}
      />
    </Modal>
  );
}

/** Opens a refund of website cards, then shows it, to be decided. */
export function OpenRefundDialog({ orderId, cardId, onClose, reload }: DialogProps & { orderId: string; cardId: string }) {
  const [form] = Form.useForm<{ reason?: string }>();
  // The same request, however often it is sent.
  const [requestId] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [busy, setBusy] = useState(false);
  const act = useAct(reload);

  const open = async ({ reason }: { reason?: string }) => {
    setBusy(true);
    let refundId = '';
    const opened = await act(async () => {
      refundId = (await post<{ id: string }>(`orders/${orderId}/refunds`, { requestId, cards: [cardId], reason: reason || null })).id;
    });
    setBusy(false);
    if (!opened) return;
    onClose();
    go('refunds', refundId);
  };
  return (
    <Modal open title="Refund this eSIM" okText="Open the refund" confirmLoading={busy} onOk={form.submit} onCancel={onClose}>
      <p>The eSIM is put on hold at once. You decide the refund on the next page.</p>
      <Form form={form} layout="vertical" onFinish={(values) => void open(values)}>
        <Form.Item name="reason" label="Reason">
          <Input placeholder="For example: we cannot supply it" maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

const amountRule = { pattern: /^\d+(\.\d{1,2})?$/, message: 'An amount such as 2.48' };

/** Records what the provider gave back, or corrects it. */
export function ProviderRefundDialog({ refund, onClose, reload }: DialogProps & { refund: ProviderRefundDetail }) {
  const [form] = Form.useForm<{ usd: string }>();
  const [busy, setBusy] = useState(false);
  const act = useAct(reload);

  const record = async ({ usd }: { usd: string }) => {
    setBusy(true);
    if (await act(() => post(`${pathOf(refund)}/amount`, { usd }), 'Recorded')) onClose();
    setBusy(false);
  };
  return (
    <Modal open title="What did the provider give back?" okText="Record" confirmLoading={busy} onOk={form.submit} onCancel={onClose}>
      <p>
        {refund.plan} cost USD {refund.costUsd}. If nothing came back, enter 0.
      </p>
      <Form form={form} layout="vertical" initialValues={{ usd: refund.amountUsd ?? undefined }} onFinish={(values) => void record(values)}>
        <Form.Item name="usd" label="Provider Refund" rules={[{ required: true, message: 'Enter the amount, or 0' }, amountRule]}>
          <Input prefix="USD" inputMode="decimal" autoFocus />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** Sets the price of one of these options. */
export function PriceDialog({ options, onClose, reload }: DialogProps & { options: { variationId: string; sku: string; priceMyr: string }[] }) {
  const [form] = Form.useForm<{ variationId: string; priceMyr: string }>();
  const [busy, setBusy] = useState(false);
  const act = useAct(reload);

  const set = async ({ variationId, priceMyr }: { variationId: string; priceMyr: string }) => {
    setBusy(true);
    if (await act(() => post(`variations/${variationId}/price`, { priceMyr }), 'The price is set')) onClose();
    setBusy(false);
  };
  const priceOf = (variationId: string) => options.find((option) => option.variationId === variationId)?.priceMyr;
  return (
    <Modal open title="Set a price" okText="Set and publish" confirmLoading={busy} onOk={form.submit} onCancel={onClose}>
      <Form
        form={form}
        layout="vertical"
        initialValues={options.length === 1 ? options[0] : {}}
        onValuesChange={({ variationId }: { variationId?: string }) => {
          if (variationId) form.setFieldValue('priceMyr', priceOf(variationId));
        }}
        onFinish={(values) => void set(values)}
      >
        <Form.Item name="variationId" label="Option" rules={[{ required: true, message: 'Pick the option' }]}>
          <Select
            disabled={options.length === 1}
            options={options.map((option) => ({ value: option.variationId, label: `${option.sku}, RM ${option.priceMyr}` }))}
          />
        </Form.Item>
        <Form.Item name="priceMyr" label="Price" rules={[{ required: true, message: 'Enter the price' }, amountRule]}>
          <Input prefix="RM" inputMode="decimal" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
