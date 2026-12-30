"use client";

import React, { useEffect, useRef, useMemo, HTMLAttributes } from "react";
import Artplayer from "artplayer";
import type { Option } from "artplayer";
import Hls from "hls.js";
import artplayerPluginHlsControl from "artplayer-plugin-hls-control";
import Image from "next/image";

import { IEpisodeServers, IEpisodeSource, Track } from "@/types/episodes";
import loadingImage from "@/assets/genkai.gif";
import { cn } from "@/lib/utils";
import { buildStreamProxyUrl } from "@/lib/local-proxy";
import { normalizeSubtitleToVtt, pickDefaultSubtitle } from "@/lib/subtitles";
import { useWatchProgress } from "@/hooks/use-watch-progress";

interface KitsunePlayerProps extends HTMLAttributes<HTMLDivElement> {
  episodeInfo: IEpisodeSource;
  animeInfo: { title: string; image: string; id: string };
  subOrDub: "sub" | "dub";
  autoSkip?: boolean;
  serversData: IEpisodeServers;
  onError?: () => void;
  onNearEnd?: () => void;
}

const HLS_CONFIG = {
  enableWorker: true,
  startFragPrefetch: true,
  maxBufferLength: 30,
  backBufferLength: 30,
  manifestLoadingTimeOut: 8000,
  levelLoadingTimeOut: 8000,
  fragLoadingTimeOut: 12000,
};

function buildHighlights(
  intro?: { start: number; end: number },
  outro?: { start: number; end: number },
) {
  const markers: { time: number; text: string }[] = [];
  if (intro && intro.start < intro.end) {
    markers.push({ time: Math.floor(intro.start), text: "Intro" });
  }
  if (outro && outro.start < outro.end) {
    markers.push({ time: Math.floor(outro.start), text: "Outro" });
  }
  return markers;
}

function buildSubtitleProxyUrl(
  track: Track | undefined,
  fallbackReferer?: string,
): string | undefined {
  if (!track?.url) return undefined;
  return buildStreamProxyUrl({
    url: track.url,
    referer: track.headers?.Referer || track.headers?.referer || fallbackReferer,
    headers: track.headers,
    proxyExp: track.proxyExp,
    proxySig: track.proxySig,
  });
}

function KitsunePlayer({
  episodeInfo,
  animeInfo,
  subOrDub,
  autoSkip = true,
  serversData,
  onError,
  onNearEnd,
  ...rest
}: KitsunePlayerProps): React.JSX.Element {
  const artContainerRef = useRef<HTMLDivElement>(null);
  const artRef = useRef<Artplayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const lastUriRef = useRef<string | null>(null);
  const nearEndFiredRef = useRef<boolean>(false);

  const autoSkipRef = useRef(autoSkip);
  autoSkipRef.current = autoSkip;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onNearEndRef = useRef(onNearEnd);
  onNearEndRef.current = onNearEnd;

  const skipTimesRef = useRef({
    introStart: 0,
    introEnd: 0,
    validIntro: false,
    outroStart: 0,
    outroEnd: 0,
    validOutro: false,
  });

  const firstSource = episodeInfo?.sources?.[0];
  const fallbackReferer = firstSource?.referer || episodeInfo?.headers?.Referer;

  const uri = useMemo(() => {
    if (!firstSource?.url) return null;
    return buildStreamProxyUrl({
      url: firstSource.url,
      referer: fallbackReferer,
      headers: firstSource.headers,
      playlistKey: firstSource.playlist_key,
      proxyExp: firstSource.proxyExp,
      proxySig: firstSource.proxySig,
    });
  }, [firstSource, fallbackReferer]);

  const validSubtitles = useMemo(
    () =>
      (episodeInfo?.subtitles ?? []).filter(
        (t) => t.url && !t.url.includes("thumbnails"),
      ),
    [episodeInfo?.subtitles],
  );

  const defaultTrack = useMemo(
    () => pickDefaultSubtitle(validSubtitles),
    [validSubtitles],
  );

  const defaultTrackProxyUrl = useMemo(
    () => buildSubtitleProxyUrl(defaultTrack, fallbackReferer),
    [defaultTrack, fallbackReferer],
  );

  // Keep skip intervals in sync with current episode
  useEffect(() => {
    const introStart = episodeInfo?.intro?.start ?? 0;
    const introEnd = episodeInfo?.intro?.end ?? 0;
    const outroStart = episodeInfo?.outro?.start ?? 0;
    const outroEnd = episodeInfo?.outro?.end ?? 0;
    skipTimesRef.current = {
      introStart,
      introEnd,
      validIntro: introStart < introEnd,
      outroStart,
      outroEnd,
      validOutro: outroStart < outroEnd,
    };
  }, [episodeInfo?.intro, episodeInfo?.outro]);

  const episodeNumber = parseInt(serversData.episodeNo, 10) || 1;
  const { reportProgress, consumeInitialSeekTime } = useWatchProgress({
    animeId: animeInfo.id,
    animeTitle: animeInfo.title,
    animeImage: animeInfo.image,
    episodeId: serversData.episodeId,
    episodeNumber,
    onResumeTimeFound: (savedTime) => {
      const art = artRef.current;
      if (
        art &&
        art.duration > 0 &&
        savedTime < art.duration - 5 &&
        art.currentTime < 5
      ) {
        art.seek = savedTime;
        consumeInitialSeekTime();
      }
    },
  });

  const reportProgressRef = useRef(reportProgress);
  reportProgressRef.current = reportProgress;
  const consumeSeekRef = useRef(consumeInitialSeekTime);
  consumeSeekRef.current = consumeInitialSeekTime;

  const buildSubtitleSetting = (
    art: Artplayer,
    tracks: Track[],
    defTrack: Track | undefined,
    mode: "sub" | "dub",
    refFallback?: string,
  ) => ({
    name: "kitsune-subtitle",
    width: 250,
    html: "Subtitle",
    tooltip: defTrack?.lang || (tracks.length > 0 ? "English" : "Off"),
    selector: [
      {
        html: "Display",
        tooltip: mode === "sub" ? "Hide" : "Show",
        switch: mode === "sub",
        onSwitch(item: any) {
          const next = !item.switch;
          art.subtitle.show = next;
          item.tooltip = next ? "Hide" : "Show";
          return next;
        },
      },
      ...tracks.map((track) => ({
        default: track.url === defTrack?.url,
        html: track.lang || "Subtitle",
        url: track.url,
        headers: track.headers,
        proxyExp: track.proxyExp,
        proxySig: track.proxySig,
      })),
    ],
    async onSelect(item: any) {
      if (item.url && typeof item.url === "string") {
        const proxiedUrl = buildSubtitleProxyUrl(
          {
            lang: item.html,
            url: item.url,
            headers: item.headers,
            proxyExp: item.proxyExp,
            proxySig: item.proxySig,
          },
          refFallback,
        );
        if (proxiedUrl) {
          art.subtitle.show = true;
          await art.subtitle.switch(proxiedUrl, {
            name: item.html,
            type: "vtt",
            onVttLoad: normalizeSubtitleToVtt,
            escape: false,
            encoding: "utf-8",
          });
        }
      }
      return item.html ?? "Subtitle";
    },
  });

  // Mount ArtPlayer once; switch streams/subtitles in-place on episode/server changes
  useEffect(() => {
    if (!artContainerRef.current || !uri) return;

    const existing = artRef.current;
    if (existing) {
      // Save progress for previous episode before switching
      if (existing.duration > 0) {
        reportProgressRef.current(existing.currentTime, existing.duration, true);
      }

      nearEndFiredRef.current = false;

      if (lastUriRef.current !== uri) {
        lastUriRef.current = uri;
        existing.option.type = firstSource?.type === "mp4" ? "mp4" : "m3u8";
        existing.poster = animeInfo.image;
        void existing.switchUrl(uri);
      }

      // Refresh subtitle menu & active track
      existing.setting.update(
        buildSubtitleSetting(
          existing,
          validSubtitles,
          defaultTrack,
          subOrDub,
          fallbackReferer,
        ) as any,
      );

      if (subOrDub === "sub" && defaultTrackProxyUrl) {
        existing.subtitle.show = true;
        void existing.subtitle.switch(defaultTrackProxyUrl, {
          name: defaultTrack?.lang || "English",
          type: "vtt",
          onVttLoad: normalizeSubtitleToVtt,
          escape: false,
          encoding: "utf-8",
        });
      } else {
        existing.subtitle.show = false;
      }

      return;
    }

    lastUriRef.current = uri;
    nearEndFiredRef.current = false;

    const subtitleConfig: Option["subtitle"] =
      subOrDub === "sub" && defaultTrackProxyUrl
        ? {
            url: defaultTrackProxyUrl,
            type: "vtt",
            onVttLoad: normalizeSubtitleToVtt,
            style: {
              color: "#FFFFFF",
              fontSize: "22px",
              textShadow: "2px 2px 4px rgba(0,0,0,0.8)",
            },
            encoding: "utf-8",
            escape: false,
          }
        : {};

    const manualSkipControl = {
      name: "manual-skip",
      position: "right" as const,
      html: `
        <div style="display: flex; align-items: center; gap: 4px; padding: 0 6px;">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>
          <span class="art-skip-text">Skip</span>
        </div>
      `,
      tooltip: "Skip",
      style: {
        display: "none",
        cursor: "pointer",
        borderRadius: "4px",
        marginRight: "10px",
        padding: "3px 0",
      },
      click(controlItem: any) {
        const art = artRef.current;
        if (!art) return;
        const { introStart, introEnd, outroStart, outroEnd, validIntro, validOutro } =
          skipTimesRef.current;
        const t = art.currentTime;
        const dur = art.duration;
        const resolvedOutroEnd = validOutro && outroEnd === 0 && dur > 0 ? dur : outroEnd;

        let target: number | null = null;
        if (validIntro && t >= introStart && t < introEnd) {
          target = introEnd;
        } else if (validOutro && t >= outroStart && t < resolvedOutroEnd) {
          target = resolvedOutroEnd === dur ? dur - 0.1 : resolvedOutroEnd;
        }

        if (target !== null) art.seek = Math.min(target, dur);
        if (controlItem.style) controlItem.style.display = "none";
      },
    };

    const art = new Artplayer({
      container: artContainerRef.current,
      url: uri,
      type: firstSource?.type === "mp4" ? "mp4" : "m3u8",
      customType: {
        m3u8: (video: HTMLMediaElement, url: string, artInstance: Artplayer) => {
          if (Hls.isSupported()) {
            if (hlsRef.current) hlsRef.current.destroy();
            const hls = new Hls(HLS_CONFIG);
            hls.loadSource(url);
            hls.attachMedia(video);
            hls.on(Hls.Events.ERROR, (_event, data) => {
              if (data.fatal) {
                console.error("Fatal HLS error:", data);
                onErrorRef.current?.();
              }
            });
            hlsRef.current = hls;
            (artInstance as any).hls = hls;
          } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
            video.src = url;
          } else {
            artInstance.notice.show = "HLS playback is not supported on your browser.";
          }
        },
      },
      plugins: [
        artplayerPluginHlsControl({
          quality: {
            control: true,
            setting: true,
            getName: (level: { height?: number }) =>
              level.height ? `${level.height}P` : "Auto",
            title: "Quality",
            auto: "Auto",
          },
          audio: {
            control: true,
            setting: true,
            getName: (track: { name?: string }) => track.name ?? "Unknown",
            title: "Audio",
            auto: "Auto",
          },
        }),
      ],
      controls: [manualSkipControl],
      highlight: buildHighlights(episodeInfo?.intro, episodeInfo?.outro),
      poster: animeInfo.image,
      volume: 0.8,
      isLive: false,
      muted: false,
      autoplay: false,
      autoOrientation: true,
      pip: true,
      autoSize: false,
      autoMini: false,
      screenshot: true,
      setting: true,
      loop: false,
      flip: false,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      subtitleOffset: true,
      miniProgressBar: false,
      mutex: true,
      backdrop: true,
      playsInline: true,
      autoPlayback: true,
      airplay: true,
      theme: "#F5316F",
      moreVideoAttr: { crossOrigin: "anonymous" },
      subtitle: subtitleConfig,
      icons: {
        loading: `<img width="60" height="60" src="${loadingImage.src}">`,
      },
    });

    artRef.current = art;
    art.setting.add(
      buildSubtitleSetting(art, validSubtitles, defaultTrack, subOrDub, fallbackReferer) as any,
    );

    const handleTimeUpdate = () => {
      if (!artRef.current || art.loading.show) return;
      const t = art.currentTime;
      const dur = art.duration;
      const { introStart, introEnd, outroStart, outroEnd, validIntro, validOutro } =
        skipTimesRef.current;

      const resolvedOutroEnd = validOutro && outroEnd === 0 && dur > 0 ? dur : outroEnd;
      const inIntro = validIntro && t >= introStart && t < introEnd;
      const inOutro = validOutro && t >= outroStart && t < resolvedOutroEnd;
      const manualSkip = art.controls["manual-skip"];

      if (autoSkipRef.current) {
        if (manualSkip?.style && manualSkip.style.display !== "none") {
          manualSkip.style.display = "none";
        }
        if (inIntro) {
          art.seek = introEnd;
        } else if (inOutro) {
          art.seek = Math.min(
            resolvedOutroEnd === dur ? dur - 0.1 : resolvedOutroEnd,
            dur,
          );
        }
      } else if (manualSkip?.style) {
        if (inIntro || inOutro) {
          if (manualSkip.style.display === "none") {
            manualSkip.style.display = "inline-flex";
          }
          const label = `Skip ${inIntro ? "Intro" : "Outro"}`;
          const el = manualSkip.querySelector(".art-skip-text");
          if (el && el.textContent !== label) el.textContent = label;
        } else if (manualSkip.style.display !== "none") {
          manualSkip.style.display = "none";
        }
      }

      if (dur > 0) {
        if (!nearEndFiredRef.current && t / dur >= 0.75) {
          nearEndFiredRef.current = true;
          onNearEndRef.current?.();
        }
        reportProgressRef.current(t, dur, false);
      }
    };

    const handleInteraction = () => {
      if (!artRef.current || art.duration <= 0) return;
      reportProgressRef.current(art.currentTime, art.duration, true);
    };

    const applyResponsiveFontSize = () => {
      if (!artRef.current) return;
      const size = Math.max(14, Math.min(32, art.height * 0.04));
      art.subtitle.style({ fontSize: `${size}px` });
    };

    const handleLoadedMetadata = () => {
      const seekTime = consumeSeekRef.current();
      if (seekTime && seekTime > 0 && art.duration > 0 && seekTime < art.duration - 5) {
        setTimeout(() => {
          if (artRef.current) artRef.current.seek = seekTime;
        }, 100);
      }
    };

    art.on("ready", () => {
      try {
        Object.defineProperty(art.subtitle, "textTrack", {
          configurable: true,
          get: () =>
            art.template.$track?.track || art.template.$video?.textTracks?.[0],
        });
      } catch {
        // Ignore if non-configurable
      }
      if (subOrDub === "sub" && defaultTrackProxyUrl) {
        art.subtitle.show = true;
      }
      applyResponsiveFontSize();
      handleLoadedMetadata();
    });

    art.on("video:loadedmetadata", handleLoadedMetadata);
    art.on("resize", applyResponsiveFontSize);
    art.on("error", (err, reconnectTime) => {
      console.error("ArtPlayer Error:", err, "Reconnect attempt:", reconnectTime);
      onErrorRef.current?.();
    });
    art.on("video:timeupdate", handleTimeUpdate);
    art.on("video:pause", handleInteraction);
    art.on("video:seeked", handleInteraction);
    art.on("video:ended", handleInteraction);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, subOrDub, defaultTrackProxyUrl, validSubtitles, animeInfo.image]);

  // Destroy ArtPlayer + Hls.js only on unmount
  useEffect(() => {
    return () => {
      const art = artRef.current;
      const hls = hlsRef.current;
      if (art && art.duration > 0) {
        reportProgressRef.current(art.currentTime, art.duration, true);
      }
      if (hls) {
        if (hls.media) hls.detachMedia();
        hls.destroy();
        hlsRef.current = null;
      }
      if (art) {
        art.pause();
        if (art.video) {
          art.video.removeAttribute("src");
          art.video.load();
        }
        art.destroy(true);
        artRef.current = null;
        lastUriRef.current = null;
      }
    };
  }, []);

  return (
    <div
      className={cn(
        "relative w-full h-auto aspect-video min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] max-h-[500px] lg:max-h-[calc(100vh-150px)] bg-black overflow-hidden",
        rest.className ?? "",
      )}
    >
      <div ref={artContainerRef} className="w-full h-full">
        {!uri && (
          <div
            className="w-full h-full flex items-center justify-center bg-cover bg-center"
            style={{ backgroundImage: `url(${animeInfo.image})` }}
          >
            <Image
              width="60"
              height="60"
              src={loadingImage.src}
              alt="Loading..."
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default KitsunePlayer;
