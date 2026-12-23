import React from "react";

interface SanctivaLogoProps {
  size?: "sm" | "md" | "lg" | "xl";
  showText?: boolean;
  orientation?: "horizontal" | "vertical";
  className?: string;
}

export const SanctivaLogo: React.FC<SanctivaLogoProps> = ({
  size = "md",
  showText = true,
  orientation = "horizontal",
  className = "",
}) => {
  const dimensions = {
    sm: { icon: 28, text: "text-lg", gap: "gap-2" },
    md: { icon: 38, text: "text-xl", gap: "gap-2.5" },
    lg: { icon: 54, text: "text-2xl", gap: "gap-3" },
    xl: { icon: 72, text: "text-3xl", gap: "gap-3.5" },
  }[size];

  return (
    <div
      className={`inline-flex items-center ${
        orientation === "vertical" ? "flex-col text-center" : "flex-row"
      } ${dimensions.gap} select-none ${className}`}
    >
      <div className="relative flex items-center justify-center">
        {/* Ambient neon backglow */}
        <div
          className="absolute -inset-1 rounded-2xl bg-cyan-400/20 blur-md pointer-events-none"
          style={{ width: dimensions.icon * 1.1, height: dimensions.icon * 1.1 }}
        />

        {/* Sanctiva Neural Shield SVG */}
        <svg
          width={dimensions.icon}
          height={dimensions.icon * 1.15}
          viewBox="0 0 100 115"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="relative drop-shadow-[0_0_12px_rgba(0,229,255,0.45)]"
        >
          <defs>
            <linearGradient id="shieldBorder" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="45%" stopColor="#00E5FF" />
              <stop offset="100%" stopColor="#0284C7" />
            </linearGradient>

            <linearGradient id="shieldFill" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor="#0D182F" />
              <stop offset="60%" stopColor="#070E1C" />
              <stop offset="100%" stopColor="#03070E" />
            </linearGradient>

            <linearGradient id="glowLine" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#67E8F9" stopOpacity="0.8" />
              <stop offset="100%" stopColor="#0284C7" stopOpacity="0.4" />
            </linearGradient>

            <filter id="neonGlow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="2.5" result="blur" />
              <feComposite in="SourceGraphic" in2="blur" operator="over" />
            </filter>
          </defs>

          {/* Outer Shield Outline */}
          <path
            d="M50 4 
               C78 4, 94 15, 94 36 
               C94 72, 68 98, 50 110 
               C32 98, 6 72, 6 36 
               C6 15, 22 4, 50 4 Z"
            fill="url(#shieldFill)"
            stroke="url(#shieldBorder)"
            strokeWidth="3.2"
          />

          {/* Inner Inset Rim */}
          <path
            d="M50 10 
               C74 10, 88 19, 88 38 
               C88 68, 65 92, 50 102 
               C35 92, 12 68, 12 38 
               C12 19, 26 10, 50 10 Z"
            stroke="#00E5FF"
            strokeOpacity="0.3"
            strokeWidth="1.2"
          />

          {/* Neural Mesh / Circuit Graph Nodes & Interconnects */}
          <g filter="url(#neonGlow)">
            {/* Connecting lines */}
            <path
              d="M50 24 L34 38 M50 24 L66 38 M50 24 L50 46
                 M34 38 L26 56 M34 38 L50 46 M34 38 L42 66
                 M66 38 L74 56 M66 38 L50 46 M66 38 L58 66
                 M50 46 L38 58 M50 46 L62 58 M50 46 L50 72
                 M26 56 L34 76 M26 56 L42 66
                 M74 56 L66 76 M74 56 L58 66
                 M38 58 L50 72 M62 58 L50 72
                 M42 66 L50 86 M58 66 L50 86
                 M34 76 L50 86 M66 76 L50 86"
              stroke="url(#glowLine)"
              strokeWidth="1.5"
            />

            {/* Neural Nodes (Circles) */}
            <circle cx="50" cy="24" r="3.5" fill="#FFFFFF" stroke="#00E5FF" strokeWidth="1.5" />
            <circle cx="34" cy="38" r="3" fill="#67E8F9" />
            <circle cx="66" cy="38" r="3" fill="#67E8F9" />
            <circle cx="26" cy="56" r="3" fill="#38BDF8" />
            <circle cx="74" cy="56" r="3" fill="#38BDF8" />
            <circle cx="50" cy="46" r="3.8" fill="#FFFFFF" stroke="#38BDF8" strokeWidth="1.5" />
            <circle cx="38" cy="58" r="2.8" fill="#00E5FF" />
            <circle cx="62" cy="58" r="2.8" fill="#00E5FF" />
            <circle cx="42" cy="66" r="2.8" fill="#38BDF8" />
            <circle cx="58" cy="66" r="2.8" fill="#38BDF8" />
            <circle cx="34" cy="76" r="2.8" fill="#67E8F9" />
            <circle cx="66" cy="76" r="2.8" fill="#67E8F9" />
            <circle cx="50" cy="72" r="3.2" fill="#E0F2FE" />
            <circle cx="50" cy="86" r="3.5" fill="#FFFFFF" stroke="#00E5FF" strokeWidth="1.5" />
          </g>
        </svg>
      </div>

      {showText && (
        <span
          className={`font-semibold tracking-tight text-white ${dimensions.text} font-sans`}
        >
          Sanctiva
        </span>
      )}
    </div>
  );
};
