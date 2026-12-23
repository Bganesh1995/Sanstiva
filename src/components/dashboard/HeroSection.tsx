"use client";

import React from "react";
import { SanctivaLogo } from "@/components/ui/SanctivaLogo";
import { ModelSelector } from "@/components/dashboard/ModelSelector";
import { useDashboard } from "@/context/DashboardContext";

export const HeroSection: React.FC = () => {
  const { currentUser } = useDashboard();
  const displayName = currentUser?.displayName || "Employee";
  return (
    <section className="relative overflow-hidden rounded-3xl border border-cyan-500/20 bg-gradient-to-r from-[#091021] via-[#0D172E] to-[#080C17] p-6 md:p-8 shadow-[0_8px_30px_rgb(0,0,0,0.4)]">
      {/* Background Cybernetic Wave and Particle Glow Elements */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {/* Subtle radial neon horizon glow */}
        <div className="absolute -top-24 right-1/4 w-96 h-96 rounded-full bg-cyan-500/10 blur-[90px]" />
        <div className="absolute -bottom-24 right-1/3 w-80 h-80 rounded-full bg-blue-600/10 blur-[80px]" />

        {/* Futuristic curved wave lines SVG */}
        <svg
          className="absolute right-0 bottom-0 w-full h-full opacity-35"
          viewBox="0 0 1000 300"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          preserveAspectRatio="none"
        >
          <path
            d="M 0,260 Q 300,140 600,210 T 1000,120"
            stroke="url(#waveGrad1)"
            strokeWidth="1.5"
            strokeDasharray="4 6"
          />
          <path
            d="M 100,290 Q 400,160 700,240 T 1000,170"
            stroke="url(#waveGrad2)"
            strokeWidth="2"
          />
          <path
            d="M 0,300 Q 350,200 650,270 T 1000,220"
            stroke="#00E5FF"
            strokeWidth="0.75"
            strokeOpacity="0.4"
          />
          <defs>
            <linearGradient id="waveGrad1" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.2" />
              <stop offset="50%" stopColor="#00E5FF" stopOpacity="0.8" />
              <stop offset="100%" stopColor="#818CF8" stopOpacity="0.3" />
            </linearGradient>
            <linearGradient id="waveGrad2" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0284C7" stopOpacity="0.1" />
              <stop offset="60%" stopColor="#38BDF8" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#00E5FF" stopOpacity="0.2" />
            </linearGradient>
          </defs>
        </svg>
      </div>

      {/* Top Row: Model Selector positioned on top-right */}
      <div className="flex justify-end mb-4 relative z-20">
        <ModelSelector />
      </div>

      {/* Main Hero Content Grid */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        {/* Left Column: Greeting & Platform Subtitle */}
        <div className="lg:col-span-7 flex flex-col gap-2">
          <div className="inline-flex items-center gap-2">
            <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-white tracking-tight">
              Hello, {displayName}
            </h2>
            <span className="text-2xl sm:text-3xl animate-bounce">👋</span>
          </div>

          <h1 className="text-xl sm:text-2xl lg:text-3xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-white via-cyan-100 to-cyan-400 tracking-tight">
            Welcome to Sanctiva
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 max-w-xl font-normal leading-relaxed mt-1">
            Your enterprise AI platform for research, development, automation, and business productivity.
          </p>
        </div>

        {/* Right Column: Hero Centerpiece Sanctiva Shield & Glowing Brand */}
        <div className="lg:col-span-5 flex items-center justify-center lg:justify-end">
          <div className="relative flex flex-col items-center justify-center p-4">
            {/* Glowing circular planet horizon highlight */}
            <div className="absolute w-48 h-48 rounded-full bg-cyan-400/15 blur-2xl pointer-events-none" />

            <SanctivaLogo
              size="xl"
              showText={true}
              orientation="vertical"
              className="relative z-10"
            />
          </div>
        </div>
      </div>
    </section>
  );
};
