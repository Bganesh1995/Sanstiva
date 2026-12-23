import React from "react";

interface ModelBrandIconProps {
  type: 'gpt' | 'ibm' | 'deepseek' | 'zai' | 'kimi' | 'qwen' | 'nvidia' | 'minimax' | 'meta';
  size?: number;
  className?: string;
}

export const ModelBrandIcon: React.FC<ModelBrandIconProps> = ({
  type,
  size = 20,
  className = "",
}) => {
  switch (type) {
    case 'gpt':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <circle cx="12" cy="12" r="10" stroke="#10B981" strokeWidth="1.8" />
          <path
            d="M12 4 C15 4, 18 7, 18 10 C18 13, 14 15, 12 17 M8 7 L16 17 M16 7 L8 17"
            stroke="#34D399"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'ibm':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect x="3" y="4" width="18" height="2.5" fill="#38BDF8" rx="0.5" />
          <rect x="3" y="8" width="18" height="2.5" fill="#38BDF8" rx="0.5" />
          <rect x="3" y="12" width="18" height="2.5" fill="#38BDF8" rx="0.5" />
          <rect x="3" y="16" width="18" height="2.5" fill="#38BDF8" rx="0.5" />
        </svg>
      );
    case 'deepseek':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <path
            d="M4 14 C4 8, 9 5, 15 5 C19 5, 20 8, 20 10 C20 14, 15 17, 11 18 C7 19, 4 17, 4 14 Z"
            stroke="#3B82F6"
            strokeWidth="2"
            fill="rgba(59, 130, 246, 0.2)"
          />
          <circle cx="15" cy="9" r="1.5" fill="#60A5FA" />
        </svg>
      );
    case 'zai':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect width="24" height="24" rx="5" fill="#1E1B4B" />
          <path
            d="M7 7 H17 L7 17 H17"
            stroke="#818CF8"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'kimi':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect width="24" height="24" rx="5" fill="#2E1C0C" />
          <path
            d="M8 6 V18 M16 6 L8 12 L16 18"
            stroke="#F59E0B"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'qwen':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <polygon
            points="12,2 21,7 21,17 12,22 3,17 3,7"
            stroke="#06B6D4"
            strokeWidth="1.8"
            fill="rgba(6, 182, 212, 0.25)"
          />
          <polygon
            points="12,6 17,9.5 17,14.5 12,17.5 7,14.5 7,9.5"
            stroke="#22D3EE"
            strokeWidth="1.4"
            fill="rgba(34, 211, 238, 0.4)"
          />
        </svg>
      );
    case 'nvidia':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <path
            d="M12 3 C6 3, 2 8, 2 13 C2 17, 6 21, 12 21 C15 21, 18 19, 19.5 17 C16.5 18, 13.5 17, 12 15 C9 15, 7 13, 7 11 C7 8.5, 9.5 6.5, 12 6.5 C15.5 6.5, 18 8.5, 19 11.5 C20 8, 16 3, 12 3 Z"
            fill="#22C55E"
          />
        </svg>
      );
    case 'minimax':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <rect width="24" height="24" rx="5" fill="#3F121C" />
          <path
            d="M6 16 V9 L9 13 L12 9 V16 M12 16 V9 L15 13 L18 9 V16"
            stroke="#F43F5E"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'meta':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
          <path
            d="M7 8 C4.5 8, 3 10, 3 12 C3 14, 4.5 16, 7 16 C9.5 16, 11 13.5, 12 12 C13 10.5, 14.5 8, 17 8 C19.5 8, 21 10, 21 12 C21 14, 19.5 16, 17 16 C14.5 16, 13 13.5, 12 12 C11 10.5, 9.5 8, 7 8 Z"
            stroke="#38BDF8"
            strokeWidth="2.2"
            fill="none"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return (
        <div
          className={`rounded-full bg-cyan-500/20 border border-cyan-400 ${className}`}
          style={{ width: size, height: size }}
        />
      );
  }
};
