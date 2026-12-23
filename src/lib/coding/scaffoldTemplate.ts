export interface TemplateFileEntry {
  path: string;
  content: string;
}

export function buildNextjsStarterFiles(input: {
  projectName: string;
  clientOrg: string;
  description: string;
}): TemplateFileEntry[] {
  const safeName =
    input.projectName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "sanctiva-app";

  return [
    {
      path: "package.json",
      content: JSON.stringify(
        {
          name: safeName,
          version: "0.1.0",
          private: true,
          scripts: {
            dev: "next dev -p 3000 -H 127.0.0.1",
            build: "next build",
            start: "next start -p 3000 -H 127.0.0.1",
            typecheck: "tsc --noEmit",
            test: "vitest run",
          },
          dependencies: {
            next: "15.5.0",
            react: "^19.1.0",
            "react-dom": "^19.1.0",
          },
          devDependencies: {
            "@types/node": "^20.17.0",
            "@types/react": "^19.1.0",
            "@types/react-dom": "^19.1.0",
            autoprefixer: "^10.4.20",
            postcss: "^8.4.49",
            tailwindcss: "^3.4.15",
            typescript: "^5.8.2",
            vitest: "^3.2.4",
          },
        },
        null,
        2
      ) + "\n",
    },
    {
      path: "tsconfig.json",
      content:
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              lib: ["dom", "dom.iterable", "esnext"],
              allowJs: false,
              skipLibCheck: true,
              strict: true,
              noEmit: true,
              esModuleInterop: true,
              module: "esnext",
              moduleResolution: "bundler",
              resolveJsonModule: true,
              isolatedModules: true,
              jsx: "preserve",
              incremental: true,
              plugins: [{ name: "next" }],
              paths: { "@/*": ["./src/*"] },
            },
            include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
            exclude: ["node_modules"],
          },
          null,
          2
        ) + "\n",
    },
    {
      path: "next.config.mjs",
      content: `/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
};

export default nextConfig;
`,
    },
    {
      path: "tailwind.config.ts",
      content: `import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#080C14",
        panel: "#0B101D",
        accent: "#00E5FF",
      },
    },
  },
  plugins: [],
};

export default config;
`,
    },
    {
      path: "postcss.config.mjs",
      content: `export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
`,
    },
    {
      path: "vitest.config.ts",
      content: `import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
`,
    },
    {
      path: "src/app/globals.css",
      content: `@tailwind base;
@tailwind components;
@tailwind utilities;

:root {
  --background: #080c14;
  --foreground: #f8fafc;
}

body {
  background: var(--background);
  color: var(--foreground);
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
}
`,
    },
    {
      path: "src/app/layout.tsx",
      content: `import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: ${JSON.stringify(`${input.projectName} — Sanctiva Workspace`)},
  description: ${JSON.stringify(input.description || "Isolated Sanctiva internal web application.")},
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#080C14] text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
`,
    },
    {
      path: "src/app/page.tsx",
      content: `export default function HomePage() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-10">
      <div className="rounded-2xl border border-[#18243E] bg-[#0B101D] p-6">
        <p className="text-xs font-mono uppercase tracking-wider text-cyan-400">
          ${input.clientOrg} • Sanctiva Isolated Workspace
        </p>
        <h1 className="mt-2 text-2xl font-bold text-white">${input.projectName}</h1>
        <p className="mt-2 text-sm text-slate-300">
          ${input.description || "Next.js 15 + React 19 + TypeScript application workspace."}
        </p>
      </div>
    </main>
  );
}
`,
    },
    {
      path: "tests/smoke.test.ts",
      content: `import { describe, expect, it } from "vitest";

describe("workspace scaffold smoke check", () => {
  it("verifies runtime test runner sanity", () => {
    expect(typeof process.env).toBe("object");
  });
});
`,
    },
  ];
}
