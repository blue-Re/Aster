import { useId } from 'react';

export function BrandMark({
  size = 26,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  const gradientId = `aster-star-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <span
      className={`brand-mark${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="240 240 544 544" focusable="false">
        <defs>
          <linearGradient id={gradientId} x1="360" y1="290" x2="670" y2="750" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#FFE7C0" />
            <stop offset="0.48" stopColor="#F0B777" />
            <stop offset="1" stopColor="#D27D3E" />
          </linearGradient>
        </defs>
        <path
          d="M512 252C532 378 646 492 772 512C646 532 532 646 512 772C492 646 378 532 252 512C378 492 492 378 512 252Z"
          fill={`url(#${gradientId})`}
        />
        <path
          d="M512 318C526 406 618 498 706 512C618 526 526 618 512 706C498 618 406 526 318 512C406 498 498 406 512 318Z"
          fill="none"
          stroke="#FFF4DD"
          strokeOpacity="0.26"
          strokeWidth="6"
        />
        <circle cx="512" cy="512" r="22" fill="#FFF4DC" opacity="0.95" />
      </svg>
    </span>
  );
}
