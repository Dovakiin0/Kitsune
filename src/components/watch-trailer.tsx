"use client";

import React, { useEffect, useState } from "react";
import { CirclePlay, XIcon } from "lucide-react";
import Button from "./common/custom-button";

const WatchTrailer = ({ videoHref }: { videoHref: string }) => {
  const [isVideoOpen, setIsVideoOpen] = useState(false);

  useEffect(() => {
    if (!isVideoOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsVideoOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVideoOpen]);

  if (!videoHref) return <></>;

  let embedUrl = videoHref;
  if (videoHref.includes("youtube.com/watch?v=")) {
    const videoId = videoHref.split("v=")[1]?.split("&")[0];
    embedUrl = `https://www.youtube.com/embed/${videoId}?autoplay=1`;
  } else if (videoHref.includes("youtu.be/")) {
    const videoId = videoHref.split("youtu.be/")[1]?.split("?")[0];
    embedUrl = `https://www.youtube.com/embed/${videoId}?autoplay=1`;
  } else if (!videoHref.includes("embed") && !videoHref.startsWith("http")) {
    embedUrl = `https://www.youtube.com/embed/${videoHref}?autoplay=1`;
  }

  return (
    <>
      <Button
        className="absolute md:flex hidden md:bottom-10 md:right-10 bottom-4 right-4 m-auto z-10"
        LeftIcon={CirclePlay}
        onClick={() => setIsVideoOpen((prev) => !prev)}
      >
        Watch Trailer
      </Button>
      {isVideoOpen && (
        <div
          onClick={() => setIsVideoOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-md animate-in fade-in duration-200"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-4xl aspect-video mx-4 md:mx-0 animate-in zoom-in-95 fade-in duration-200"
          >
            <button
              onClick={() => setIsVideoOpen(false)}
              className="absolute -top-12 right-0 text-white text-xl bg-neutral-900/80 ring-1 backdrop-blur-md rounded-full p-2 hover:bg-neutral-800 transition-colors"
            >
              <XIcon className="size-5" />
            </button>
            <div className="size-full border-2 border-white/20 rounded-2xl overflow-hidden isolate z-[1] relative shadow-2xl">
              <iframe
                src={embedUrl}
                className="size-full rounded-2xl"
                allowFullScreen
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              ></iframe>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default WatchTrailer;
