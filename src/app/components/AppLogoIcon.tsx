import React from 'react';

export const AppLogoIcon: React.FC<{ size?: number }> = ({ size = 22 }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 128 128"
    width={size}
    height={size}
    fill="none"
    aria-hidden="true"
  >
    <g stroke="#043f96" strokeWidth="3.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M60 22 L43 26 L36 35 L22 44 L17 61 L23 79 L35 90 L47 99 L60 95 Z" fill="#199ae8" />
      <polygon points="60,22 43,26 49,38 60,36" fill="#2ccce4" />
      <polygon points="36,35 22,44 33,52 42,40" fill="#54ece5" />
      <polygon points="17,61 23,79 34,74 32,63" fill="#0d52cf" />
      <path d="M35 46 H46 L50 50 H60 V78 H35 Z" fill="#1dbce8" />
      <line x1="35" y1="53" x2="60" y2="53" />
    </g>
    <g stroke="#043f96" strokeWidth="3.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M68 22 L85 26 L94 35 L106 44 L111 61 L105 78 L93 90 L83 96 L83 111 L70 98 L68 95 Z" fill="#22c8dc" />
      <polygon points="85,26 94,35 84,42 79,38" fill="#70f5de" />
      <polygon points="105,78 93,90 82,81 93,74" fill="#1c8ae6" />
      <path d="M68 50 H93 V76 L83 84 H68 Z" fill="#24c4df" />
      <polygon points="68,84 83,84 93,90 83,96 83,111 68,95" fill="#1471df" />
      <line x1="68" y1="53" x2="93" y2="53" />
    </g>
  </svg>
);
