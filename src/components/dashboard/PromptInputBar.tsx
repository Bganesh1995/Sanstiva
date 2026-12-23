"use client";

import React, { useState, useRef } from "react";
import { Paperclip, Mic, Send } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { AutoResizeTextarea } from "@/components/ui/AutoResizeTextarea";

export const PromptInputBar: React.FC = () => {
  const {
    promptInputValue,
    setPromptInputValue,
    sendChatMessage,
    setActiveTab,
  } = useDashboard();

  const [isRecording, setIsRecording] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const submitPrompt = () => {
    if (!promptInputValue.trim()) return;

    void sendChatMessage(promptInputValue);
    setPromptInputValue("");
    setActiveTab("chat");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitPrompt();
  };

  const handleMicClick = () => {
    setIsRecording(!isRecording);
    if (!isRecording) {
      // Mock speech input
      setTimeout(() => {
        setPromptInputValue("Synthesize the Q3 operational telemetry report for executive review.");
        setIsRecording(false);
      }, 1500);
    }
  };

  return (
    <div className="w-full">
      <form onSubmit={handleSubmit} className="relative">
        <div className="relative flex items-end w-full px-4 py-2.5 rounded-3xl bg-[#0D1424]/90 border border-slate-700/60 focus-within:border-cyan-400 focus-within:shadow-[0_0_25px_-3px_rgba(0,229,255,0.35)] transition-all">
          {/* File Attachment Button */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="p-1.5 rounded-full text-slate-400 hover:text-cyan-400 hover:bg-slate-800 transition-colors shrink-0"
            title="Attach enterprise file or dataset"
          >
            <Paperclip className="w-4 h-4" />
          </button>
          <input
            type="file"
            ref={fileInputRef}
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files[0]) {
                setPromptInputValue(`Analyze file: ${e.target.files[0].name}`);
              }
            }}
          />

          {/* Multi-line Prompt Input Field */}
          <AutoResizeTextarea
            value={promptInputValue}
            onChangeValue={setPromptInputValue}
            onSubmitPrompt={submitPrompt}
            maxHeightPx={160}
            placeholder="Ask Sanctiva anything..."
            className="flex-1 bg-transparent px-3 py-0.5 text-sm text-white placeholder-slate-400 focus:outline-none"
          />

          {/* Right Action Buttons */}
          <div className="flex items-center gap-2 shrink-0 pb-0.5">
            {/* Microphone Button */}
            <button
              type="button"
              onClick={handleMicClick}
              className={`p-1.5 rounded-full transition-colors ${
                isRecording
                  ? "bg-rose-500/20 text-rose-400 animate-pulse"
                  : "text-slate-400 hover:text-cyan-400 hover:bg-slate-800"
              }`}
              title="Voice dictation"
            >
              <Mic className="w-4 h-4" />
            </button>

            {/* Cyan Send Capsule Button */}
            <button
              type="submit"
              disabled={!promptInputValue.trim()}
              className="flex items-center justify-center w-9 h-7 rounded-full bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 disabled:hover:bg-cyan-400 text-[#080C14] transition-all shadow-[0_0_12px_rgba(0,229,255,0.4)] hover:shadow-[0_0_18px_rgba(0,229,255,0.7)]"
              title="Send to Sanctiva"
            >
              <Send className="w-3.5 h-3.5 fill-[#080C14]" />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
