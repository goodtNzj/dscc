import { useState, useEffect } from "react";

const THINKING_FRAMES = ["✻", "✼", "✽", "✾", "❀"];
const LOADING_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function useAnimation(
  frames: string[] = LOADING_FRAMES,
  intervalMs: number = 120
): string {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((f) => (f + 1) % frames.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [frames.length, intervalMs]);

  return frames[frame]!;
}

export { THINKING_FRAMES, LOADING_FRAMES };
