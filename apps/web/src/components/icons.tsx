import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'plus'
  | 'search'
  | 'library'
  | 'settings'
  | 'pin'
  | 'edit'
  | 'trash'
  | 'archive'
  | 'restore'
  | 'send'
  | 'stop'
  | 'copy'
  | 'check'
  | 'chevron'
  | 'spark'
  | 'model'
  | 'close'
  | 'refresh'
  | 'arrowDown'
  | 'info'
  | 'folder'
  | 'file'
  | 'image'
  | 'paperclip'
  | 'chat'
  | 'beaker'
  | 'laptop'
  | 'cloud'
  | 'brain';

const PATHS: Record<IconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  library: (
    <>
      <path d="M5 4h10a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2V4z" />
      <path d="M5 17a2 2 0 0 1 2-2h10" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  pin: (
    <>
      <path d="M9 3h6l-1 6 4 3v2H6v-2l4-3z" />
      <path d="M12 14v7" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z" />
      <path d="M14.5 6.5l3 3" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" />,
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
    </>
  ),
  restore: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </>
  ),
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  check: <path d="M5 12.5l4.2 4.2L19 7" />,
  chevron: <path d="M6 9l6 6 6-6" />,
  spark: <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />,
  model: (
    <>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
      <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4v5h-5" />
    </>
  ),
  arrowDown: <path d="M12 5v14M6 13l6 6 6-6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  folder: (
    <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M4 17l5-5 4 4 2-2 5 5" />
    </>
  ),
  paperclip: (
    <path d="M20.4 11.6l-8.7 8.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a2 2 0 1 1-2.8-2.8l8.3-8.3" />
  ),
  chat: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  beaker: (
    <>
      <path d="M9 3h6M10 3v6l-5.5 9a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3" />
      <path d="M7.5 15h9" />
    </>
  ),
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="11" rx="2" />
      <path d="M2.5 19h19M9 19h6" />
    </>
  ),
  cloud: (
    <path d="M7.2 18.5h9.6a4 4 0 0 0 .7-7.94 6 6 0 0 0-11.45-.75A4.5 4.5 0 0 0 7.2 18.5z" />
  ),
  brain: (
    <>
      <path d="M9.5 4.5a3 3 0 0 0-3 3 3 3 0 0 0-1.2 5.6A3 3 0 0 0 8 18.5a3 3 0 0 0 4-1.5v-11a2 2 0 0 0-2.5-1.5z" />
      <path d="M14.5 4.5a3 3 0 0 1 3 3 3 3 0 0 1 1.2 5.6A3 3 0 0 1 16 18.5a3 3 0 0 1-4-1.5" />
      <path d="M8.5 9.5c1.5 0 2 .8 2 2M15.5 9.5c-1.5 0-2 .8-2 2M9.2 14.5c1.3-.1 2 .5 2.2 1.5M14.8 14.5c-1.3-.1-2 .5-2.2 1.5" />
    </>
  ),
};

export function Icon({
  name,
  size = 16,
  ...rest
}: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}
