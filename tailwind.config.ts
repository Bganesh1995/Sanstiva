import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        navy: {
          950: "#060911",
          900: "#080C14",
          850: "#0B101D",
          800: "#0F1626",
          750: "#131C31",
          700: "#18243E",
          600: "#223354",
        },
        cyan: {
          400: "#22D3EE",
          500: "#06B6D4",
          350: "#00E5FF",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "-apple-system", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 25px -5px rgba(0, 229, 255, 0.35)",
        "glow-sm": "0 0 15px -3px rgba(0, 229, 255, 0.25)",
        "glow-purple": "0 0 25px -5px rgba(168, 85, 247, 0.35)",
        "glow-blue": "0 0 25px -5px rgba(59, 130, 246, 0.35)",
        "glow-emerald": "0 0 25px -5px rgba(16, 185, 129, 0.35)",
        "glow-amber": "0 0 25px -5px rgba(245, 158, 11, 0.35)",
        "glow-pink": "0 0 25px -5px rgba(236, 72, 153, 0.35)",
      },
      animation: {
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "shimmer": "shimmer 2.5s infinite linear",
      },
      keyframes: {
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
      },
    },
  },
  plugins: [],
};
export default config;
