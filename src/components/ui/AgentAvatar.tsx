import React from "react";
import { AgentColor } from "@/types/dashboard";

interface AgentAvatarProps {
  color: AgentColor;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  glow?: boolean;
}

const colorPalettes: Record<
  AgentColor,
  {
    helmetTop: string;
    helmetBase: string;
    visorFill: string;
    eyeGlow: string;
    earRims: string;
    highlight: string;
    outerGlow: string;
    symbol?: string;
  }
> = {
  purple: {
    helmetTop: "#C084FC",
    helmetBase: "#581C87",
    visorFill: "#1E112A",
    eyeGlow: "#E9D5FF",
    earRims: "#A855F7",
    highlight: "#F3E8FF",
    outerGlow: "rgba(168, 85, 247, 0.4)",
  },
  blue: {
    helmetTop: "#60A5FA",
    helmetBase: "#1E3A8A",
    visorFill: "#0B1528",
    eyeGlow: "#93C5FD",
    earRims: "#3B82F6",
    highlight: "#DBEAFE",
    outerGlow: "rgba(59, 130, 246, 0.4)",
  },
  green: {
    helmetTop: "#4ADE80",
    helmetBase: "#14532D",
    visorFill: "#0A2016",
    eyeGlow: "#86EFAC",
    earRims: "#22C55E",
    highlight: "#DCFCE7",
    outerGlow: "rgba(34, 197, 94, 0.4)",
  },
  amber: {
    helmetTop: "#FBBF24",
    helmetBase: "#78350F",
    visorFill: "#24180A",
    eyeGlow: "#FDE68A",
    earRims: "#F59E0B",
    highlight: "#FEF3C7",
    outerGlow: "rgba(245, 158, 11, 0.4)",
  },
  magenta: {
    helmetTop: "#F472B6",
    helmetBase: "#831843",
    visorFill: "#260B18",
    eyeGlow: "#FBCFE8",
    earRims: "#EC4899",
    highlight: "#FCE7F3",
    outerGlow: "rgba(236, 72, 153, 0.4)",
  },
  teal: {
    helmetTop: "#2DD4BF",
    helmetBase: "#134E4A",
    visorFill: "#081E1C",
    eyeGlow: "#99F6E4",
    earRims: "#14B8A6",
    highlight: "#CCFBF1",
    outerGlow: "rgba(20, 184, 166, 0.4)",
  },
};

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  color,
  size = "md",
  className = "",
  glow = true,
}) => {
  const p = colorPalettes[color] || colorPalettes.blue;
  const dim = {
    sm: 40,
    md: 56,
    lg: 72,
    xl: 96,
  }[size];

  const uid = `avatar-${color}-${size}`;

  return (
    <div
      className={`relative inline-flex items-center justify-center select-none ${className}`}
      style={{ width: dim, height: dim }}
    >
      {/* Outer ambient glow halo */}
      {glow && (
        <div
          className="absolute inset-0 rounded-full blur-md opacity-70 pointer-events-none transition-opacity duration-300 group-hover:opacity-100"
          style={{ background: p.outerGlow }}
        />
      )}

      {/* 3D Glossy Robot Character Vector */}
      <svg
        width={dim}
        height={dim}
        viewBox="0 0 100 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="relative z-10 transition-transform duration-300 group-hover:scale-105"
      >
        <defs>
          {/* Main helmet sphere gradient */}
          <radialGradient id={`${uid}-head`} cx="38%" cy="32%" r="65%">
            <stop offset="0%" stopColor={p.highlight} />
            <stop offset="25%" stopColor={p.helmetTop} />
            <stop offset="85%" stopColor={p.helmetBase} />
            <stop offset="100%" stopColor="#05070D" />
          </radialGradient>

          {/* Visor gradient */}
          <linearGradient id={`${uid}-visor`} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor={p.visorFill} />
            <stop offset="60%" stopColor="#07090F" />
            <stop offset="100%" stopColor="#020408" />
          </linearGradient>

          {/* Visor glass reflection */}
          <linearGradient id={`${uid}-visorgloss`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.4" />
            <stop offset="40%" stopColor="#FFFFFF" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </linearGradient>

          {/* Ear muff gradient */}
          <radialGradient id={`${uid}-ear`} cx="40%" cy="40%" r="60%">
            <stop offset="0%" stopColor={p.highlight} />
            <stop offset="40%" stopColor={p.earRims} />
            <stop offset="100%" stopColor="#0A0F1D" />
          </radialGradient>

          {/* Eye glow filter */}
          <filter id={`${uid}-eyeGlow`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
        </defs>

        {/* Small top antenna / fin */}
        <path
          d="M47 8 C47 5, 53 5, 53 8 L52 18 L48 18 Z"
          fill={p.earRims}
          opacity="0.9"
        />
        <circle cx="50" cy="6" r="3.5" fill={p.highlight} />

        {/* Ear headphones / cups (Left & Right) */}
        <ellipse cx="14" cy="52" rx="7" ry="14" fill={`url(#${uid}-ear)`} />
        <ellipse cx="15" cy="52" rx="4.5" ry="10" fill={p.earRims} opacity="0.6" />
        <ellipse cx="86" cy="52" rx="7" ry="14" fill={`url(#${uid}-ear)`} />
        <ellipse cx="85" cy="52" rx="4.5" ry="10" fill={p.earRims} opacity="0.6" />

        {/* Neck collar */}
        <path
          d="M36 84 C36 82, 64 82, 64 84 L68 94 C68 96, 32 96, 32 94 Z"
          fill="#0D1629"
          stroke={p.earRims}
          strokeWidth="1.2"
        />

        {/* Main Robot Helmet Head */}
        <path
          d="M50 16 
             C74 16, 84 28, 84 52 
             C84 76, 72 86, 50 86 
             C28 86, 16 76, 16 52 
             C16 28, 26 16, 50 16 Z"
          fill={`url(#${uid}-head)`}
          stroke="rgba(255,255,255,0.15)"
          strokeWidth="1.5"
        />

        {/* Helmet Top Specular Reflection Highlight */}
        <ellipse
          cx="44"
          cy="26"
          rx="22"
          ry="7"
          fill="#FFFFFF"
          opacity="0.32"
          transform="rotate(-8 44 26)"
        />

        {/* Dark Visor Frame */}
        <path
          d="M26 44 
             C26 38, 74 38, 74 44 
             C76 56, 75 66, 71 70 
             C65 74, 35 74, 29 70 
             C25 66, 24 56, 26 44 Z"
          fill={`url(#${uid}-visor)`}
          stroke={p.earRims}
          strokeWidth="1.6"
        />

        {/* Visor Diagonal Light Flare */}
        <path
          d="M28 45 C32 40, 68 40, 72 45 L62 68 C45 68, 35 68, 28 65 Z"
          fill={`url(#${uid}-visorgloss)`}
          opacity="0.6"
        />

        {/* Glowing Ocular Eyes / Visor Display */}
        <g filter={`url(#${uid}-eyeGlow)`}>
          {/* Left Eye */}
          <ellipse cx="39" cy="54" rx="6" ry="7" fill={p.eyeGlow} />
          <ellipse cx="40" cy="53" rx="2" ry="2.5" fill="#FFFFFF" />

          {/* Right Eye */}
          <ellipse cx="61" cy="54" rx="6" ry="7" fill={p.eyeGlow} />
          <ellipse cx="62" cy="53" rx="2" ry="2.5" fill="#FFFFFF" />

          {/* Under-eye cybernetic accent bars */}
          <rect x="36" y="64" width="7" height="1.8" rx="0.9" fill={p.highlight} opacity="0.8" />
          <rect x="57" y="64" width="7" height="1.8" rx="0.9" fill={p.highlight} opacity="0.8" />
        </g>
      </svg>
    </div>
  );
};
