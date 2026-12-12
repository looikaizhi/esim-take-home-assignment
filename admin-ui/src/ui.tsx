import { App, ConfigProvider } from 'antd';
import type { ReactNode } from 'react';
import './base.css';

export function Theme({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: '#08766d',
          colorLink: '#08766d',
          colorText: '#17252e',
          colorTextSecondary: '#60707d',
          colorTextPlaceholder: '#687986',
          colorBorder: '#cfd9dd',
          colorBorderSecondary: '#dee5e8',
          colorBgLayout: '#f5f7f9',
          colorError: '#b53242',
          colorWarning: '#a56005',
          colorSuccess: '#086b51',
          fontFamily: 'var(--font-sans)',
          borderRadius: 8,
          borderRadiusLG: 14,
          controlHeight: 38,
          controlHeightSM: 32,
        },
        components: {
          Button: {
            fontWeight: 560,
            contentFontSize: 13,
            contentFontSizeSM: 12,
            primaryShadow: 'none',
            defaultShadow: '0 1px 2px #17252e08',
          },
          Table: {
            headerBg: '#f9fbfc',
            headerColor: '#546674',
            headerSplitColor: 'transparent',
            cellPaddingBlockMD: 14,
            cellPaddingInlineMD: 18,
            cellFontSizeMD: 13,
            cellPaddingBlockSM: 12,
            cellPaddingInlineSM: 12,
            cellFontSizeSM: 13,
            rowHoverBg: '#f6fbfa',
          },
          Tabs: { horizontalItemGutter: 26, inkBarColor: '#08766d' },
          Segmented: { trackBg: '#e7edf0', itemSelectedColor: '#17252e' },
        },
      }}
    >
      <App>{children}</App>
    </ConfigProvider>
  );
}

export function Mark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 34" aria-hidden="true">
      <path fill="#08796e" d="M2 8Q2 1 9 1H19Q21 1 22.7 2.7L28.3 8.3Q30 10 30 12V26Q30 33 23 33H9Q2 33 2 26Z" />
      <path d="M9 24v-4m6.5 4v-9M22 24V10" stroke="white" strokeLinecap="round" strokeWidth="3.4" />
    </svg>
  );
}

export function Brand({ buyer = false }: { buyer?: boolean }) {
  return (
    <div className="brand">
      <Mark />
      eSIM{!buyer && <span>admin</span>}
    </div>
  );
}

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="heading">
      <h1>{title}</h1>
      {children && <div className="tools">{children}</div>}
    </div>
  );
}

export function Count({ children }: { children: ReactNode }) {
  return <span className="count">{children}</span>;
}
