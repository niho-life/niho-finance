import type { ReactNode } from "react";

export type NavIconName =
  | "contracts"
  | "library"
  | "customers"
  | "home"
  | "statements"
  | "entries"
  | "documents"
  | "reports"
  | "calendar"
  | "invoices"
  | "receivables"
  | "payables"
  | "payroll"
  | "expenses"
  | "closing"
  | "settings"
  | "export";

/** Line icons of the mock (docs/design/mock/v1.html), 24px grid. */
const PATHS: Record<
  NavIconName | "signOut" | "camera" | "more" | "link" | "upload" | "warning",
  ReactNode
> = {
  signOut: <path d="M10 4H4v16h6M9 12h12m-4-4 4 4-4 4" />,
  customers: (
    <path d="M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M17 5a4 4 0 0 1 0 7m1 3q4 1 4 6" />
  ),
  home: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  statements: <path d="M4 6h16M4 12h16M4 18h10" />,
  entries: (
    <>
      <path d="M5 4h14v16H5z" />
      <path d="M9 9h6M9 13h6M9 17h3" />
    </>
  ),
  documents: (
    <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </>
  ),
  library: <path d="M3 5h7l2 3h9v12H3zM3 11h18" />,
  contracts: (
    <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5M10 17c1.5-4 2.5-4 2.5-1.5S14.5 17 16 15.5" />
    </>
  ),
  reports: <path d="M4 20V10M10 20V4M16 20v-8M22 20H2" />,
  calendar: (
    <>
      <path d="M4 6h16v14H4z" />
      <path d="M4 10h16M8 3v5M16 3v5" />
    </>
  ),
  invoices: (
    <>
      <path d="M4 4h16v16H4z" />
      <path d="M8 9h8M8 13h5" />
    </>
  ),
  receivables: <path d="M4 7h16v13H4zM8 10l4 4 4-4m-4-5v9" />,
  payables: <path d="M4 7h16v13H4zM8 13l4-4 4 4m-4 4V9" />,
  payroll: (
    <>
      <path d="M3 6h18v12H3z" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M6.5 9.5v5M17.5 9.5v5" />
    </>
  ),
  expenses: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  closing: (
    <>
      <path d="M12 3a9 9 0 1 0 9 9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  export: (
    <>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4 17v3h16v-3" />
    </>
  ),
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  link: (
    <path d="M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1.5 1.5M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1.5-1.5" />
  ),
  upload: <path d="M12 16V4M7.5 8.5 12 4l4.5 4.5M5 17v3h14v-3" />,
  warning: <path d="M12 4 3 20h18L12 4zm0 6v4m0 3h.01" />,
  more: <path d="M4 7h16M4 12h16M4 17h16" />,
};

export function NavIcon({
  name,
  className = "size-[18px]",
}: {
  name: keyof typeof PATHS;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
