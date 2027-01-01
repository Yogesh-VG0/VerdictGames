"use client";

import { useTheme } from "@/hooks/useTheme";
import { AnimatePresence, m as motion, useReducedMotion } from "framer-motion";
import { Sun, Moon } from "lucide-react";
import { useEffect } from "react";

export default function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const reducedMotion = useReducedMotion();
  // The browser bar follows the theme chosen here, not only the device setting.
  useEffect(() => {
    document.querySelectorAll('meta[name="theme-color"]').forEach(meta =>
      meta.setAttribute("content", theme === "dark" ? "#08080b" : "#f8fafc"));
  }, [theme]);

  return (
    <motion.button
      type="button"
      tabIndex={0}
      whileTap={reducedMotion ? undefined : { scale: 0.9 }}
      onClick={toggle}
      className="relative size-11 rounded-xl border border-border bg-surface-2 flex items-center justify-center text-secondary hover:text-foreground hover:border-border-hover transition-colors"
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
    >
      <AnimatePresence initial={false}>
        <motion.span
          key={theme}
          initial={reducedMotion ? false : { rotate: -90, opacity: 0 }}
          animate={{ rotate: 0, opacity: 1 }}
          transition={{ duration: 0.2 }}
          aria-hidden="true"
          className="flex items-center justify-center"
        >
          {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}
