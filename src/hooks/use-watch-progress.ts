"use client";

import { useCallback, useEffect, useRef } from "react";
import { useAuthStore } from "@/store/auth-store";
import useBookMarks from "@/hooks/use-get-bookmark";
import { pb } from "@/lib/pocketbase";

const WATCH_PROGRESS_UPDATE_INTERVAL_MS = 10_000;
const WATCH_PROGRESS_MIN_WATCH_TIME_S = 10;

interface UseWatchProgressParams {
  animeId: string;
  animeTitle: string;
  animeImage: string;
  episodeId: string;
  episodeNumber: number;
  enabled?: boolean;
  onResumeTimeFound?: (seconds: number) => void;
}

export function useWatchProgress({
  animeId,
  animeTitle,
  animeImage,
  episodeId,
  episodeNumber,
  enabled = true,
  onResumeTimeFound,
}: UseWatchProgressParams) {
  const { auth } = useAuthStore();
  const { createOrUpdateBookMark, syncWatchProgress } = useBookMarks({
    populate: false,
  });

  const infoRef = useRef({ animeId, animeTitle, animeImage, episodeId, episodeNumber });
  infoRef.current = { animeId, animeTitle, animeImage, episodeId, episodeNumber };

  const onResumeRef = useRef(onResumeTimeFound);
  onResumeRef.current = onResumeTimeFound;

  const bookmarkIdRef = useRef<string | null>(null);
  const bookmarkAnimeIdRef = useRef<string>("");
  const inflightBookmarkRef = useRef<Promise<string | null> | null>(null);
  const watchedRecordIdRef = useRef<string | null>(null);
  const lastUpdateTimeRef = useRef<number>(0);
  const hasMetMinWatchTimeRef = useRef<boolean>(false);
  const initialSeekTimeRef = useRef<number | null>(null);

  const ensureBookmarkId = useCallback(async (): Promise<string | null> => {
    const info = infoRef.current;
    if (bookmarkIdRef.current && bookmarkAnimeIdRef.current === info.animeId) {
      return bookmarkIdRef.current;
    }
    if (inflightBookmarkRef.current && bookmarkAnimeIdRef.current === info.animeId) {
      return inflightBookmarkRef.current;
    }
    const currentUserId = auth?.id || pb.authStore.record?.id;
    if (!currentUserId || !info.animeId || info.animeId === "0") return null;

    bookmarkAnimeIdRef.current = info.animeId;
    inflightBookmarkRef.current = createOrUpdateBookMark(
      String(info.animeId),
      info.animeTitle || "Anime",
      info.animeImage || "",
      "watching",
      false,
    )
      .then((id) => {
        if (id && bookmarkAnimeIdRef.current === info.animeId) {
          bookmarkIdRef.current = id;
        }
        return id;
      })
      .finally(() => {
        inflightBookmarkRef.current = null;
      });

    return inflightBookmarkRef.current;
  }, [auth?.id, createOrUpdateBookMark]);

  const syncNow = useCallback(
    async (currentTime: number, duration: number) => {
      if (!Number.isFinite(duration) || duration <= 0) return;
      const bId = await ensureBookmarkId();
      if (!bId) return;
      const info = infoRef.current;
      const recordId = await syncWatchProgress(bId, watchedRecordIdRef.current, {
        episodeId: info.episodeId,
        episodeNumber: info.episodeNumber || 1,
        current: currentTime,
        duration,
      });
      if (recordId) {
        watchedRecordIdRef.current = recordId;
      }
    },
    [ensureBookmarkId, syncWatchProgress],
  );

  const reportProgress = useCallback(
    (currentTime: number, duration: number, force: boolean = false) => {
      if (!enabled || !Number.isFinite(duration) || duration <= 0) return;
      const now = Date.now();

      if (
        !hasMetMinWatchTimeRef.current &&
        currentTime >= WATCH_PROGRESS_MIN_WATCH_TIME_S
      ) {
        hasMetMinWatchTimeRef.current = true;
        if (!watchedRecordIdRef.current) {
          lastUpdateTimeRef.current = now;
          void syncNow(currentTime, duration);
          return;
        }
      }

      if (force) {
        if (
          hasMetMinWatchTimeRef.current ||
          watchedRecordIdRef.current ||
          currentTime >= WATCH_PROGRESS_MIN_WATCH_TIME_S
        ) {
          hasMetMinWatchTimeRef.current = true;
          lastUpdateTimeRef.current = now;
          void syncNow(currentTime, duration);
        }
        return;
      }

      if (
        (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current) &&
        now - lastUpdateTimeRef.current > WATCH_PROGRESS_UPDATE_INTERVAL_MS
      ) {
        lastUpdateTimeRef.current = now;
        void syncNow(currentTime, duration);
      }
    },
    [enabled, syncNow],
  );

  const consumeInitialSeekTime = useCallback((): number | null => {
    const t = initialSeekTimeRef.current;
    initialSeekTimeRef.current = null;
    return t;
  }, []);

  useEffect(() => {
    const currentUserId = auth?.id || pb.authStore.record?.id;
    watchedRecordIdRef.current = null;
    hasMetMinWatchTimeRef.current = false;
    initialSeekTimeRef.current = null;
    lastUpdateTimeRef.current = 0;

    if (!enabled || !currentUserId || !animeId || animeId === "0" || !episodeId) {
      if (!currentUserId || !animeId || animeId === "0") {
        bookmarkIdRef.current = null;
        bookmarkAnimeIdRef.current = "";
      }
      return;
    }

    let isMounted = true;

    const loadHistory = async () => {
      const id = await ensureBookmarkId();
      if (!isMounted || !id) return;

      try {
        const expanded = await pb.collection("bookmarks").getOne(id, {
          expand: "watchHistory",
          requestKey: null,
        });
        if (!isMounted) return;

        const history = expanded.expand?.watchHistory as any[] | undefined;
        const existing = history?.find(
          (w: any) =>
            (episodeNumber && Number(w.episodeNumber) === episodeNumber) ||
            (w.episodeId && w.episodeId === episodeId),
        );

        if (existing) {
          watchedRecordIdRef.current = existing.id;
          const savedTime =
            typeof existing.current === "number" ? existing.current : null;
          initialSeekTimeRef.current = savedTime;
          hasMetMinWatchTimeRef.current =
            savedTime !== null && savedTime >= WATCH_PROGRESS_MIN_WATCH_TIME_S;
          if (savedTime && savedTime > 0 && onResumeRef.current) {
            onResumeRef.current(savedTime);
          }
        }
      } catch (e) {
        console.error("Error fetching bookmark watch history:", e);
      }
    };

    void loadHistory();
    return () => {
      isMounted = false;
    };
  }, [enabled, auth?.id, animeId, episodeId, episodeNumber, ensureBookmarkId]);

  return {
    reportProgress,
    consumeInitialSeekTime,
  };
}
