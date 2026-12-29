"use client";

import React, { useEffect, useRef, useState } from "react";

interface BlurFadeProps {
  children: React.ReactNode;
  className?: string;
  variant?: {
    hidden: { y: number };
    visible: { y: number };
  };
  duration?: number;
  delay?: number;
  yOffset?: number;
  inView?: boolean;
  inViewMargin?: string;
  blur?: string;
}

export default function BlurFade({
  children,
  className,
  variant,
  duration = 0.4,
  delay = 0,
  yOffset = 6,
  inView = false,
  inViewMargin = "-50px",
  blur = "6px",
}: BlurFadeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!inView);

  useEffect(() => {
    if (!inView) {
      setVisible(true);
      return;
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: inViewMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView, inViewMargin]);

  const hiddenY = variant?.hidden?.y ?? yOffset;
  const visibleY = variant?.visible?.y ?? 0;

  return (
    <div
      ref={ref}
      className={className}
      style={{
        opacity: visible ? 1 : 0,
        transform: `translateY(${visible ? visibleY : hiddenY}px)`,
        filter: visible ? "blur(0px)" : `blur(${blur})`,
        transitionProperty: "opacity, transform, filter",
        transitionDuration: `${duration}s`,
        transitionTimingFunction: "ease-out",
        transitionDelay: `${0.04 + delay}s`,
      }}
    >
      {children}
    </div>
  );
}
