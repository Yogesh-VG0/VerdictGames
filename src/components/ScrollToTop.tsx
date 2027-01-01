"use client";

import { preferredScrollBehavior } from '@/lib/utils/motion';
import { useState, useEffect } from "react";
import { m as motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { ArrowUp } from "lucide-react";

export default function ScrollToTop() {
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setVisible(window.scrollY > 600);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          initial={reducedMotion ? false : { opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.8 }}
          transition={{ duration: reducedMotion ? 0 : 0.16 }}
          onClick={() => window.scrollTo({ top: 0, behavior: preferredScrollBehavior() })}
          className="fixed bottom-24 md:bottom-8 right-4 z-40 w-10 h-10 rounded-full bg-surface border border-border shadow-xl backdrop-blur-xl flex items-center justify-center text-secondary hover:text-foreground hover:border-accent/40 transition-all"
          aria-label="Scroll to top"
        >
          <ArrowUp className="w-4 h-4" />
        </motion.button>
      )}
    </AnimatePresence>
  );
}
