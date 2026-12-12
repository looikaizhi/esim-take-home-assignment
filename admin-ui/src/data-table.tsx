import { Table, type TableColumnsType, type TableProps } from 'antd';

// Keep Ant's sorting, pagination and selection. On narrow screens each field
// carries its own heading, so a record can stack without a horizontal scroll.
export function DataTable<T extends object>({ columns, ...props }: TableProps<T> & { columns: TableColumnsType<T> }) {
  const fields: TableColumnsType<T> = columns.map((column, i) => ({
    ...column,
    onCell: () => ({
      className: i === 0 ? 'record-title' : !column.title ? 'record-actions' : undefined,
      'data-label': i > 0 && typeof column.title === 'string' ? column.title : '',
    }),
  }));
  return <Table<T> {...props} className="records" columns={fields} />;
}

export function rowLink(open: () => void) {
  return {
    className: 'clickable',
    onClick: (event: React.MouseEvent) => {
      if ((event.target as Element).closest('button,a,input,label,[role="button"]') || window.getSelection()?.toString()) return;
      open();
    },
  };
}
