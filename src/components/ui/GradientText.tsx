'use client';

import { useEffect, useRef } from 'react';
import type { ComponentProps, CSSProperties } from 'react';
import { cn } from '@/lib/utils';

type GradientTextProps = ComponentProps<'span'> & {
  text: string;
  gradient?: string;
  neon?: boolean;
};

function GradientText({
  text,
  className,
  gradient = 'linear-gradient(90deg, #3b82f6 0%, #a855f7 20%, #ec4899 50%, #a855f7 80%, #3b82f6 100%)',
  neon = false,
  ...props
}: GradientTextProps) {
  const heading = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = heading.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      node.toggleAttribute('data-visible', entry.isIntersecting);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const style: CSSProperties = { backgroundImage: gradient };

  return (
    <span {...props} ref={heading} className={cn('relative inline-block', className)} data-slot="gradient-text">
      <span style={style} className="m-0 text-transparent bg-clip-text">
        {text}
      </span>
      {neon && <span aria-hidden="true" style={style}
        className="m-0 absolute top-0 left-0 text-transparent bg-clip-text blur-[8px] mix-blend-plus-lighter">
        {text}
      </span>}
    </span>
  );
}

export { GradientText, type GradientTextProps };
export default GradientText;
