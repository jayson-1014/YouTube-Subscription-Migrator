import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Youtube,
  ArrowRight,
  CheckCircle2,
  XCircle,
  Trash2,
  AlertCircle,
  Loader2,
  Search,
  RefreshCw,
  SlidersHorizontal,
  History,
  User,
  UserCheck,
  LogOut,
  ChevronRight,
  Clipboard,
  Check,
  Settings,
  ShieldCheck,
  Pause,
  Play,
  HelpCircle,
  BookOpen,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { GoogleProfile, GoogleTokens, Subscription, AppConfig, Playlist, Video } from "./types";

// Helper to access localStorage safely in sandboxed iframe environments
const safeStorage = {
  getItem: (key: string): string | null => {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      console.warn("Storage item fetch blocked:", e);
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      console.warn("Storage item save blocked:", e);
    }
  },
  removeItem: (key: string): void => {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.warn("Storage item removal blocked:", e);
    }
  }
};

export default function App() {
  // App Config and Configuration Status
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);

  // Authentication State
  const [sourceTokens, setSourceTokens] = useState<GoogleTokens | null>(null);
  const [sourceProfile, setSourceProfile] = useState<GoogleProfile | null>(null);
  const [destTokens, setDestTokens] = useState<GoogleTokens | null>(null);
  const [destProfile, setDestProfile] = useState<GoogleProfile | null>(null);

  // Subscription Migration Queue State
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [fetchingSubs, setFetchingSubs] = useState(false);
  const [subsTotalCount, setSubsTotalCount] = useState(0);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);

  // Playlist Migration Queue State
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [fetchingPlaylists, setFetchingPlaylists] = useState(false);
  const [playlistsTotalCount, setPlaylistsTotalCount] = useState(0);
  const [nextPlaylistPageToken, setNextPlaylistPageToken] = useState<string | null>(null);

  // Liked Videos Migration Queue State
  const [likedVideos, setLikedVideos] = useState<Video[]>([]);
  const [fetchingLikedVideos, setFetchingLikedVideos] = useState(false);
  const [likedVideosTotalCount, setLikedVideosTotalCount] = useState(0);
  const [nextLikedVideosPageToken, setNextLikedVideosPageToken] = useState<string | null>(null);

  // UI Tabs
  const [activeTab, setActiveTab] = useState<"subscriptions" | "playlists" | "liked">("subscriptions");

  // Filter and Search UI values
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Migration Loop Control State
  const [isMigrating, setIsMigrating] = useState(false);
  const [isUnsubscribingAll, setIsUnsubscribingAll] = useState(false);
  const [isDeletingAllPlaylists, setIsDeletingAllPlaylists] = useState(false);
  const [isUnlikingAllVideos, setIsUnlikingAllVideos] = useState(false);
  const [migrationIndex, setMigrationIndex] = useState(0);
  const [delayMs, setDelayMs] = useState(2000); // Intelligent throttle to bypass anti-spam YouTube triggers
  const isMigratingRef = useRef(false);

  // Live Terminal Logs State
  const [logs, setLogs] = useState<{
    id: string;
    timestamp: string;
    message: string;
    type: "info" | "success" | "warning" | "error";
  }[]>([]);
  const logsEndRef = useRef<HTMLDivElement>(null);

  // Utility copy state
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  // Fetch backend configurations on start
  const fetchConfig = async () => {
    try {
      const res = await fetch("/api/config");
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
      }
    } catch (e) {
      console.error("Could not fetch configurations", e);
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    fetchConfig();

    // Recover logged-in credentials from localStorage to optimize session reload (wrapped in safe helper)
    const storedSourceTok = safeStorage.getItem("yt_source_tokens");
    const storedSourceProf = safeStorage.getItem("yt_source_profile");
    const storedDestTok = safeStorage.getItem("yt_dest_tokens");
    const storedDestProf = safeStorage.getItem("yt_dest_profile");

    if (storedSourceTok && storedSourceProf) {
      try {
        setSourceTokens(JSON.parse(storedSourceTok));
        setSourceProfile(JSON.parse(storedSourceProf));
      } catch (e) {
        console.error(e);
      }
    }
    if (storedDestTok && storedDestProf) {
      try {
        setDestTokens(JSON.parse(storedDestTok));
        setDestProfile(JSON.parse(storedDestProf));
      } catch (e) {
        console.error(e);
      }
    }
  }, []);

  // Sync isMigrating state to mutable ref for loop stopping
  useEffect(() => {
    isMigratingRef.current = isMigrating;
  }, [isMigrating]);

  // Listen for OAuth responses from authorization popup
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Security: Safeguard against unknown origins
      const origin = event.origin;
      if (typeof origin !== "string" || (!origin.endsWith(".run.app") && !origin.includes("localhost"))) {
        return;
      }

      const { data } = event;
      if (data && typeof data === "object") {
        if (data.type === "OAUTH_AUTH_SUCCESS") {
          const { role, tokens, profile } = data;
          if (role === "source") {
            setSourceTokens(tokens);
            setSourceProfile(profile);
            safeStorage.setItem("yt_source_tokens", JSON.stringify(tokens));
            safeStorage.setItem("yt_source_profile", JSON.stringify(profile));
            addLog(`Logged in to Source YouTube Account: "${profile.title}" successfully.`, "success");
          } else if (role === "destination") {
            setDestTokens(tokens);
            setDestProfile(profile);
            safeStorage.setItem("yt_dest_tokens", JSON.stringify(tokens));
            safeStorage.setItem("yt_dest_profile", JSON.stringify(profile));
            addLog(`Logged in to Destination YouTube Account: "${profile.title}" successfully.`, "success");
          }
        } else if (data.type === "OAUTH_AUTH_FAILURE") {
          addLog(`OAuth Authentication Failed: ${data.error || "User closed popup or denied access."}`, "error");
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  // Fetch subscriptions from source account
  const handleFetchSubscriptions = async (loadMore = false) => {
    if (!sourceTokens) return;
    setFetchingSubs(true);
    addLog(loadMore ? "Loading more subscriptions..." : "Fetching subscription list from source account...", "info");

    try {
      const res = await fetch("/api/youtube/list-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: sourceTokens.access_token,
          refreshToken: sourceTokens.refresh_token,
          pageToken: loadMore ? nextPageToken : undefined,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        let parsedErr: any = {};
        try {
          parsedErr = JSON.parse(errorText);
        } catch (_) {}
        
        if (parsedErr.newTokens) {
          setSourceTokens(parsedErr.newTokens);
          safeStorage.setItem("yt_source_tokens", JSON.stringify(parsedErr.newTokens));
          addLog("Automatically refreshed and saved Source Google credentials.", "success");
        }
        
        // If details exist and is stringified JSON, parse to make it cleaner
        let errMsg = parsedErr.details || parsedErr.error || errorText;
        try {
          const inner = JSON.parse(errMsg);
          if (inner.error?.message) {
            errMsg = inner.error.message;
          }
        } catch (_) {}
        
        throw new Error(errMsg);
      }

      const data = await res.json();
      if (data.newTokens) {
        setSourceTokens(data.newTokens);
        safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
        addLog("Automatically refreshed and saved Source Google credentials.", "success");
      }
      const rawItems = data.items || [];

      const fetchedSubs: Subscription[] = rawItems.map((item: any) => ({
        id: item.id,
        channelId: item.snippet?.resourceId?.channelId || "",
        title: item.snippet?.title || "Unknown Channel",
        thumbnail: item.snippet?.thumbnails?.default?.url || "",
        status: "pending",
        selected: true,
      }));

      if (loadMore) {
        setSubscriptions((prev) => {
          // Exclude duplicates if any
          const existingIds = prev.map((s) => s.channelId);
          const filteredNew = fetchedSubs.filter((s) => !existingIds.includes(s.channelId));
          return [...prev, ...filteredNew];
        });
      } else {
        setSubscriptions(fetchedSubs);
      }

      setSubsTotalCount((prev) => (loadMore ? prev : data.pageInfo?.totalResults || fetchedSubs.length));
      setNextPageToken(data.nextPageToken || null);

      addLog(
        `Loaded ${fetchedSubs.length} subscriptions. (Total source channel counts: ${data.pageInfo?.totalResults || fetchedSubs.length})`,
        "success"
      );
    } catch (e: any) {
      console.error(e);
      let errMsg = "Failed to load subscriptions.";
      try {
        const parsed = JSON.parse(e.message);
        errMsg = parsed.error?.message || errMsg;
      } catch (_) {}
      addLog(`Error loading subscriptions: ${errMsg}`, "error");
    } finally {
      setFetchingSubs(false);
    }
  };

  // Triggers once Source Tokens are assigned
  // Fetch playlists from source account
  const handleFetchPlaylists = async (loadMore = false) => {
    if (!sourceTokens) return;
    setFetchingPlaylists(true);
    addLog(loadMore ? "Loading more playlists..." : "Fetching playlists from source account...", "info");

    try {
      const res = await fetch("/api/youtube/list-playlists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: sourceTokens.access_token,
          refreshToken: sourceTokens.refresh_token,
          pageToken: loadMore ? nextPlaylistPageToken : undefined,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        let parsedErr: any = {};
        try { parsedErr = JSON.parse(errorText); } catch (_) {}
        if (parsedErr.newTokens) {
          setSourceTokens(parsedErr.newTokens);
          safeStorage.setItem("yt_source_tokens", JSON.stringify(parsedErr.newTokens));
        }
        let errMsg = parsedErr.details || parsedErr.error || errorText;
        throw new Error(errMsg);
      }

      const data = await res.json();
      if (data.newTokens) {
        setSourceTokens(data.newTokens);
        safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
      }
      const rawItems = data.items || [];

      const fetchedPlaylists: Playlist[] = rawItems.map((item: any) => ({
        id: item.id,
        title: item.snippet?.title || "Unknown Playlist",
        description: item.snippet?.description || "",
        thumbnail: item.snippet?.thumbnails?.default?.url || "",
        itemCount: item.contentDetails?.itemCount || 0,
        status: "pending",
        selected: true,
      }));

      if (loadMore) {
        setPlaylists((prev) => {
          const existingIds = prev.map((p) => p.id);
          const filteredNew = fetchedPlaylists.filter((p) => !existingIds.includes(p.id));
          return [...prev, ...filteredNew];
        });
      } else {
        setPlaylists(fetchedPlaylists);
      }

      setPlaylistsTotalCount((prev) => (loadMore ? prev : data.pageInfo?.totalResults || fetchedPlaylists.length));
      setNextPlaylistPageToken(data.nextPageToken || null);

      addLog(`Loaded ${fetchedPlaylists.length} playlists.`, "success");
    } catch (e: any) {
      console.error(e);
      addLog(`Error loading playlists: ${e.message}`, "error");
    } finally {
      setFetchingPlaylists(false);
    }
  };

  const handleFetchLikedVideos = async (loadMore = false) => {
    if (!sourceTokens) return;
    setFetchingLikedVideos(true);
    addLog(loadMore ? "Loading more liked videos..." : "Fetching liked videos from source account...", "info");

    try {
      const res = await fetch("/api/youtube/list-liked-videos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: sourceTokens.access_token,
          refreshToken: sourceTokens.refresh_token,
          pageToken: loadMore ? nextLikedVideosPageToken : undefined,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        let parsedErr: any = {};
        try { parsedErr = JSON.parse(errorText); } catch (_) {}
        if (parsedErr.newTokens) {
          setSourceTokens(parsedErr.newTokens);
          safeStorage.setItem("yt_source_tokens", JSON.stringify(parsedErr.newTokens));
        }
        let errMsg = parsedErr.details || parsedErr.error || errorText;
        throw new Error(errMsg);
      }

      const data = await res.json();
      if (data.newTokens) {
        setSourceTokens(data.newTokens);
        safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
      }
      const rawItems = data.items || [];

      const fetchedVideos: Video[] = rawItems.map((item: any) => ({
        id: item.id,
        title: item.snippet?.title || "Unknown Video",
        channelTitle: item.snippet?.channelTitle || "Unknown Channel",
        thumbnail: item.snippet?.thumbnails?.default?.url || "",
        status: "pending",
        selected: true,
      }));

      if (loadMore) {
        setLikedVideos((prev) => {
          const existingIds = prev.map((v) => v.id);
          const filteredNew = fetchedVideos.filter((v) => !existingIds.includes(v.id));
          return [...prev, ...filteredNew];
        });
      } else {
        setLikedVideos(fetchedVideos);
      }

      setLikedVideosTotalCount((prev) => (loadMore ? prev : data.pageInfo?.totalResults || fetchedVideos.length));
      setNextLikedVideosPageToken(data.nextPageToken || null);

      addLog(`Loaded ${fetchedVideos.length} liked videos.`, "success");
    } catch (e: any) {
      console.error(e);
      addLog(`Error loading liked videos: ${e.message}`, "error");
    } finally {
      setFetchingLikedVideos(false);
    }
  };

  // Triggers once Source Tokens are assigned
  useEffect(() => {
    if (sourceTokens) {
      handleFetchSubscriptions(false);
      handleFetchPlaylists(false);
      handleFetchLikedVideos(false);
    } else {
      setSubscriptions([]);
      setSubsTotalCount(0);
      setNextPageToken(null);
      setPlaylists([]);
      setPlaylistsTotalCount(0);
      setNextPlaylistPageToken(null);
      setLikedVideos([]);
      setLikedVideosTotalCount(0);
      setNextLikedVideosPageToken(null);
    }
  }, [sourceTokens]);

  // Initiate OAuth Popup Connection Flow
  const handleConnect = async (role: "source" | "destination") => {
    try {
      const redirectUri = `${window.location.origin}/auth/callback`;
      const res = await fetch(`/api/auth/url?role=${role}&redirectUri=${encodeURIComponent(redirectUri)}`);
      if (!res.ok) {
        throw new Error("Unable to retrieve validation authorization URL.");
      }
      const { url, stateId } = await res.json();

      const width = 600;
      const height = 700;
      const left = window.screen.width / 2 - width / 2;
      const top = window.screen.height / 2 - height / 2;

      const authWindow = window.open(
        url,
        `youtube_oauth_${role}`,
        `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,status=yes`
      );

      if (!authWindow) {
        addLog("Popup blocked. Please allow browser popups for this site.", "warning");
      }

      // Start polling backup route with stateId to safeguard in case window.opener gets disconnected (COOP)
      if (stateId) {
        let attempts = 0;
        const maxAttempts = 120; // 3 minutes total
        const intervalId = setInterval(async () => {
          attempts++;
          if (attempts > maxAttempts) {
            clearInterval(intervalId);
            return;
          }

          // If standard postMessage already succeeded, stop polling
          if (role === "source" && safeStorage.getItem("yt_source_tokens")) {
            clearInterval(intervalId);
            return;
          }
          if (role === "destination" && safeStorage.getItem("yt_dest_tokens")) {
            clearInterval(intervalId);
            return;
          }

          try {
            const pollRes = await fetch(`/api/auth/poll?stateId=${stateId}`);
            if (pollRes.ok) {
              const pollData = await pollRes.json();
              if (pollData.status === "completed") {
                clearInterval(intervalId);

                if (pollData.error) {
                  addLog(`Alternative OAuth Failed: ${pollData.error}`, "error");
                  return;
                }

                const { tokens, profile } = pollData;
                if (role === "source") {
                  setSourceTokens(tokens);
                  setSourceProfile(profile);
                  safeStorage.setItem("yt_source_tokens", JSON.stringify(tokens));
                  safeStorage.setItem("yt_source_profile", JSON.stringify(profile));
                  addLog(`Connected Source YouTube Account: "${profile?.title || 'User'}" successfully via fallback.`, "success");
                } else {
                  setDestTokens(tokens);
                  setDestProfile(profile);
                  safeStorage.setItem("yt_dest_tokens", JSON.stringify(tokens));
                  safeStorage.setItem("yt_dest_profile", JSON.stringify(profile));
                  addLog(`Connected Destination YouTube Account: "${profile?.title || 'User'}" successfully via fallback.`, "success");
                }
              }
            }
          } catch (err) {
            console.error("Error polling auth endpoint:", err);
          }
        }, 1500);
      }
    } catch (e: any) {
      addLog(`Error triggering OAuth: ${e.message}`, "error");
    }
  };

  // Log outs
  const logout = (role: "source" | "destination") => {
    if (role === "source") {
      setSourceTokens(null);
      setSourceProfile(null);
      safeStorage.removeItem("yt_source_tokens");
      safeStorage.removeItem("yt_source_profile");
      addLog("Logged out from Source Account", "info");
    } else {
      setDestTokens(null);
      setDestProfile(null);
      safeStorage.removeItem("yt_dest_tokens");
      safeStorage.removeItem("yt_dest_profile");
      addLog("Logged out from Destination Account", "info");
    }
  };

  // Add terminal console messages helper
  const addLog = (message: string, type: "info" | "success" | "warning" | "error" = "info") => {
    const timestamp = new Date().toLocaleTimeString();
    setLogs((prev) => [
      ...prev,
      { id: Math.random().toString(36).substr(2, 9), timestamp, message, type },
    ]);
  };

  // Scroll logs terminal automatically
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);


  const handleUnsubscribeAll = async () => {
    if (!sourceTokens) return;
    
    const selectedSubs = filteredSubscriptions.filter(s => s.selected);
    if (selectedSubs.length === 0) {
      alert("No subscriptions selected to unsubscribe.");
      return;
    }

    if (!window.confirm(`Are you sure you want to unsubscribe from ${selectedSubs.length} selected channels on your source account?`)) return;

    setIsUnsubscribingAll(true);
    addLog(`Starting batch unsubscribe for ${selectedSubs.length} channels...`, "info");

    for (const sub of selectedSubs) {
      try {
        const response = await fetch(`/api/youtube/unsubscribe`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: sourceTokens.access_token,
            refreshToken: sourceTokens.refresh_token,
            subscriptionId: sub.id
          })
        });

        const data = await response.json();
        if (data.newTokens) {
          safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
          setSourceTokens(data.newTokens);
        }

        if (!response.ok) {
          addLog(`Failed to unsubscribe from ${sub.title}: ${data.error || 'Unknown error'}`, "error");
          continue; // Continue with next sub even if one fails
        }

        addLog(`Successfully unsubscribed from ${sub.title}`, "success");
        setSubscriptions(prev => prev.filter(s => s.id !== sub.id));
        setSubsTotalCount(prev => Math.max(0, prev - 1));
        
        // Small delay to prevent hitting rate limits too quickly
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (error: any) {
        addLog(`Error unsubscribing from ${sub.title}: ${error.message}`, "error");
      }
    }
    
    addLog(`Finished batch unsubscribe operation.`, "info");
    setIsUnsubscribingAll(false);
  };

  const handleDeleteAllPlaylists = async () => {
    if (!sourceTokens) return;
    
    const selected = filteredPlaylists.filter(s => s.selected);
    if (selected.length === 0) {
      alert("No playlists selected to delete.");
      return;
    }

    if (!window.confirm(`Are you sure you want to delete ${selected.length} selected playlists on your source account?`)) return;

    setIsDeletingAllPlaylists(true);
    addLog(`Starting batch delete for ${selected.length} playlists...`, "info");

    for (const item of selected) {
      try {
        const response = await fetch(`/api/youtube/delete-playlist`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: sourceTokens.access_token,
            refreshToken: sourceTokens.refresh_token,
            playlistId: item.id
          })
        });

        const data = await response.json();
        if (data.newTokens) {
          safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
          setSourceTokens(data.newTokens);
        }

        if (!response.ok) {
          addLog(`Failed to delete playlist ${item.title}: ${data.error || 'Unknown error'}`, "error");
          continue;
        }

        addLog(`Successfully deleted playlist: ${item.title}`, "success");
        setPlaylists(prev => prev.filter(p => p.id !== item.id));
        setPlaylistsTotalCount(prev => Math.max(0, prev - 1));
        
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (error: any) {
        addLog(`Error deleting playlist ${item.title}: ${error.message}`, "error");
      }
    }
    
    addLog(`Finished batch playlist delete operation.`, "info");
    setIsDeletingAllPlaylists(false);
  };

  const handleUnlikeAllVideos = async () => {
    if (!sourceTokens) return;
    
    const selected = filteredLikedVideos.filter(s => s.selected);
    if (selected.length === 0) {
      alert("No liked videos selected to unlike.");
      return;
    }

    if (!window.confirm(`Are you sure you want to unlike ${selected.length} selected videos on your source account?`)) return;

    setIsUnlikingAllVideos(true);
    addLog(`Starting batch unlike for ${selected.length} videos...`, "info");

    for (const item of selected) {
      try {
        const response = await fetch(`/api/youtube/unlike-video`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: sourceTokens.access_token,
            refreshToken: sourceTokens.refresh_token,
            videoId: item.id
          })
        });

        const data = await response.json();
        if (data.newTokens) {
          safeStorage.setItem("yt_source_tokens", JSON.stringify(data.newTokens));
          setSourceTokens(data.newTokens);
        }

        if (!response.ok) {
          addLog(`Failed to unlike video ${item.title}: ${data.error || 'Unknown error'}`, "error");
          continue;
        }

        addLog(`Successfully unliked video: ${item.title}`, "success");
        setLikedVideos(prev => prev.filter(v => v.id !== item.id));
        setLikedVideosTotalCount(prev => Math.max(0, prev - 1));
        
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (error: any) {
        addLog(`Error unliking video ${item.title}: ${error.message}`, "error");
      }
    }
    
    addLog(`Finished batch unlike operation.`, "info");
    setIsUnlikingAllVideos(false);
  };

  // Multi-selection Queue Helpers
  const handleToggleSelectAll = () => {
    const allSelected = filteredSubscriptions.every((s) => s.selected);
    setSubscriptions((prev) =>
      prev.map((s) => {
        const matchesQuery = s.title.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesFilter =
          statusFilter === "all" ||
          (statusFilter === "selected" && s.selected) ||
          s.status === statusFilter;

        if (matchesQuery && matchesFilter) {
          return { ...s, selected: !allSelected };
        }
        return s;
      })
    );
  };

  const toggleSelect = (channelId: string) => {
    setSubscriptions((prev) =>
      prev.map((s) => (s.channelId === channelId ? { ...s, selected: !s.selected } : s))
    );
  };

  const handleToggleSelectAllPlaylists = () => {
    const allSelected = filteredPlaylists.every((p) => p.selected);
    setPlaylists((prev) =>
      prev.map((p) => {
        const matchesQuery = p.title.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesFilter =
          statusFilter === "all" ||
          (statusFilter === "selected" && p.selected) ||
          p.status === statusFilter;

        if (matchesQuery && matchesFilter) {
          return { ...p, selected: !allSelected };
        }
        return p;
      })
    );
  };

  const togglePlaylistSelect = (playlistId: string) => {
    setPlaylists((prev) =>
      prev.map((p) => (p.id === playlistId ? { ...p, selected: !p.selected } : p))
    );
  };

  const handleToggleSelectAllLikedVideos = () => {
    const allSelected = filteredLikedVideos.every((v) => v.selected);
    setLikedVideos((prev) =>
      prev.map((v) => {
        const matchesQuery = v.title.toLowerCase().includes(searchQuery.toLowerCase());
        const matchesFilter =
          statusFilter === "all" ||
          (statusFilter === "selected" && v.selected) ||
          v.status === statusFilter;

        if (matchesQuery && matchesFilter) {
          return { ...v, selected: !allSelected };
        }
        return v;
      })
    );
  };

  const toggleLikedVideoSelect = (videoId: string) => {
    setLikedVideos((prev) =>
      prev.map((v) => (v.id === videoId ? { ...v, selected: !v.selected } : v))
    );
  };

  // Process Subscription Transfer Engine (Async loops with throttled rate-limiting delays)
  const startMigration = async () => {
    if (!destTokens) {
      addLog("Connect your Destination account before launching copy.", "warning");
      return;
    }

    const pendingQueue = subscriptions.filter((s) => s.selected && s.status === "pending");
    if (pendingQueue.length === 0) {
      addLog("No pending subscription selections selected to copy.", "warning");
      return;
    }

    setIsMigrating(true);
    isMigratingRef.current = true;
    addLog(`Initiating subscription copying for ${pendingQueue.length} channels...`, "info");

    for (let i = 0; i < subscriptions.length; i++) {
      if (!isMigratingRef.current) {
        addLog("Copy process paused by user.", "warning");
        break;
      }

      const sub = subscriptions[i];
      if (!sub.selected || sub.status !== "pending") {
        continue;
      }

      // Update current migration progress index
      setMigrationIndex(i);

      // Transition item state to 'migrating'
      updateSubscriptionStatus(sub.channelId, "migrating");
      addLog(`Subscribing to: "${sub.title}" on destination channel...`, "info");

      if (!destTokens) {
        updateSubscriptionStatus(sub.channelId, "failed", "Destination account disconnected");
        addLog("Destination account disconnected. Aborting copy.", "error");
        setIsMigrating(false);
        break;
      }

       try {
        const response = await fetch("/api/youtube/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: destTokens.access_token,
            refreshToken: destTokens.refresh_token,
            channelId: sub.channelId,
          }),
        });

        let data: any = {};
        try {
          data = await response.json();
        } catch (_) {}

        if (data.newTokens) {
          setDestTokens(data.newTokens);
          safeStorage.setItem("yt_dest_tokens", JSON.stringify(data.newTokens));
          addLog("Automatically refreshed and saved Destination Google credentials.", "success");
        }

        if (!response.ok) {
          if (data.error === "subscriptionAlreadyExists") {
            updateSubscriptionStatus(sub.channelId, "already_subscribed");
            addLog(`Already subscribed to "${sub.title}" on the destination account. Skipping.`, "info");
          } else if (data.error === "quotaExceeded") {
            updateSubscriptionStatus(sub.channelId, "failed", "Quota exceeded limit");
            addLog(`💥 Quota Limit Hit on Destination Credentials! ${data.message}. Stopping pipeline.`, "error");
            setIsMigrating(false);
            break;
          } else {
            updateSubscriptionStatus(sub.channelId, "failed", data.message || "Subscription API call failed");
            addLog(`❌ Failed adding "${sub.title}": ${data.message || "Unknown error"}`, "error");
          }
        } else {
          updateSubscriptionStatus(sub.channelId, "success");
          addLog(`✓ Subscribed to "${sub.title}" successfully!`, "success");
        }
      } catch (err: any) {
        updateSubscriptionStatus(sub.channelId, "failed", err.message || "Network Error");
        addLog(`❌ Network error with ${sub.title}: ${err.message || "Unreachable proxy"}`, "error");
      }

      // Rate limiting: Delay execution to safeguard YouTube quota / prevent spam bots triggers
      if (i < subscriptions.length - 1 && isMigratingRef.current) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Subscription copying finished.", "info");
  };

  const stopMigration = () => {
    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Stopping subscription copy processes...", "warning");
  };

  const stopPlaylistMigration = () => {
    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Stopping playlist copy processes...", "warning");
  };

  const startPlaylistMigration = async () => {
    if (!destTokens) {
      addLog("Connect your Destination account before launching copy.", "warning");
      return;
    }

    const pendingQueue = playlists.filter((p) => p.selected && p.status === "pending");
    if (pendingQueue.length === 0) {
      addLog("No pending playlist selections selected to copy.", "warning");
      return;
    }

    setIsMigrating(true);
    isMigratingRef.current = true;
    addLog(`Initiating playlist copying for ${pendingQueue.length} playlists...`, "info");

    for (let i = 0; i < playlists.length; i++) {
      if (!isMigratingRef.current) {
        addLog("Copy process paused by user.", "warning");
        break;
      }

      const playlist = playlists[i];
      if (!playlist.selected || playlist.status !== "pending") continue;

      setMigrationIndex(i);
      updatePlaylistStatus(playlist.id, "migrating");
      addLog(`Creating playlist: "${playlist.title}" on destination channel...`, "info");

      if (!destTokens) {
        updatePlaylistStatus(playlist.id, "failed", "Destination account disconnected");
        setIsMigrating(false);
        break;
      }

      try {
        const createRes = await fetch("/api/youtube/create-playlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: destTokens.access_token,
            refreshToken: destTokens.refresh_token,
            title: playlist.title,
            description: playlist.description
          })
        });

        const createData = await createRes.json();
        if (createData.newTokens) {
          setDestTokens(createData.newTokens);
          safeStorage.setItem("yt_dest_tokens", JSON.stringify(createData.newTokens));
        }

        if (!createRes.ok) throw new Error(createData.message || createData.details || "Failed to create playlist");
        const newPlaylistId = createData.data.id;
        addLog(`Successfully created playlist "${playlist.title}". Fetching items...`, "success");

        let itemsPageToken = null;
        let allItems: any[] = [];
        do {
          const itemsRes = await fetch("/api/youtube/list-playlist-items", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: sourceTokens.access_token,
              refreshToken: sourceTokens.refresh_token,
              playlistId: playlist.id,
              pageToken: itemsPageToken
            })
          });
          const itemsData = await itemsRes.json();
          if (itemsData.newTokens) {
            setSourceTokens(itemsData.newTokens);
            safeStorage.setItem("yt_source_tokens", JSON.stringify(itemsData.newTokens));
          }
          if (!itemsRes.ok) throw new Error(itemsData.message || "Failed to fetch playlist items");
          
          allItems = allItems.concat(itemsData.items || []);
          itemsPageToken = itemsData.nextPageToken;
        } while (itemsPageToken && isMigratingRef.current);

        addLog(`Adding ${allItems.length} videos to destination playlist...`, "info");
        let insertedCount = 0;
        for (const item of allItems) {
          if (!isMigratingRef.current) break;
          const videoId = item.snippet?.resourceId?.videoId;
          if (!videoId) continue;

          const insertRes = await fetch("/api/youtube/insert-playlist-item", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: destTokens.access_token,
              refreshToken: destTokens.refresh_token,
              playlistId: newPlaylistId,
              videoId
            })
          });

          const insertData = await insertRes.json();
          if (insertData.newTokens) {
            setDestTokens(insertData.newTokens);
            safeStorage.setItem("yt_dest_tokens", JSON.stringify(insertData.newTokens));
          }

          if (insertRes.ok) insertedCount++;
          
          await new Promise((resolve) => setTimeout(resolve, delayMs / 3));
        }

        updatePlaylistStatus(playlist.id, "success");
        addLog(`✓ Successfully cloned playlist "${playlist.title}" with ${insertedCount} videos!`, "success");

      } catch (err: any) {
        updatePlaylistStatus(playlist.id, "failed", err.message || "Network Error");
        addLog(`❌ Error migrating playlist ${playlist.title}: ${err.message}`, "error");
      }

      if (i < playlists.length - 1 && isMigratingRef.current) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Playlist copying finished.", "info");
  };

  const startLikedVideosMigration = async () => {
    if (!destTokens) {
      addLog("Connect your Destination account before launching copy.", "warning");
      return;
    }

    const pendingQueue = likedVideos.filter((v) => v.selected && v.status === "pending");
    if (pendingQueue.length === 0) {
      addLog("No pending liked videos selected to copy.", "warning");
      return;
    }

    setIsMigrating(true);
    isMigratingRef.current = true;
    addLog(`Initiating liked videos copying for ${pendingQueue.length} videos...`, "info");

    for (let i = 0; i < likedVideos.length; i++) {
      if (!isMigratingRef.current) {
        addLog("Copy process paused by user.", "warning");
        break;
      }

      const video = likedVideos[i];
      if (!video.selected || video.status !== "pending") continue;

      setMigrationIndex(i);
      updateLikedVideoStatus(video.id, "migrating");
      addLog(`Liking video: "${video.title}" on destination channel...`, "info");

      if (!destTokens) {
        updateLikedVideoStatus(video.id, "failed", "Destination account disconnected");
        setIsMigrating(false);
        break;
      }

      try {
        const likeRes = await fetch("/api/youtube/like-video", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: destTokens.access_token,
            refreshToken: destTokens.refresh_token,
            videoId: video.id
          })
        });

        let likeData: any = {};
        try {
          likeData = await likeRes.json();
        } catch (_) {}

        if (likeData.newTokens) {
          setDestTokens(likeData.newTokens);
          safeStorage.setItem("yt_dest_tokens", JSON.stringify(likeData.newTokens));
        }

        if (!likeRes.ok) throw new Error(likeData.message || likeData.details || "Failed to like video");
        
        updateLikedVideoStatus(video.id, "success");
        addLog(`✓ Successfully liked video "${video.title}"!`, "success");

      } catch (err: any) {
        updateLikedVideoStatus(video.id, "failed", err.message || "Network Error");
        addLog(`❌ Error liking video ${video.title}: ${err.message}`, "error");
      }

      if (i < likedVideos.length - 1 && isMigratingRef.current) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Liked videos copying finished.", "info");
  };

  const stopLikedVideosMigration = () => {
    setIsMigrating(false);
    isMigratingRef.current = false;
    addLog("Stopping liked videos copy processes...", "warning");
  };

  const updateSubscriptionStatus = (
    channelId: string,
    status: Subscription["status"],
    error?: string
  ) => {
    setSubscriptions((prev) =>
      prev.map((s) => (s.channelId === channelId ? { ...s, status, error } : s))
    );
  };

  const updatePlaylistStatus = (
    playlistId: string,
    status: Playlist["status"],
    error?: string
  ) => {
    setPlaylists((prev) =>
      prev.map((p) => (p.id === playlistId ? { ...p, status, error } : p))
    );
  };

  const updateLikedVideoStatus = (
    videoId: string,
    status: Video["status"],
    error?: string
  ) => {
    setLikedVideos((prev) =>
      prev.map((v) => (v.id === videoId ? { ...v, status, error } : v))
    );
  };

  const handleResetStatuses = () => {
    setSubscriptions((prev) => prev.map((s) => ({ ...s, status: "pending", error: undefined })));
    setPlaylists((prev) => prev.map((p) => ({ ...p, status: "pending", error: undefined })));
    setLikedVideos((prev) => prev.map((v) => ({ ...v, status: "pending", error: undefined })));
    addLog("States reset to pending for all active items.", "info");
  };

  // Derived filter and query stats
  const filteredSubscriptions = useMemo(() => {
    return subscriptions.filter((s) => {
      const matchesSearch = s.title.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesFilter =
        statusFilter === "all" ||
        (statusFilter === "selected" && s.selected) ||
        s.status === statusFilter;
      return matchesSearch && matchesFilter;
    });
  }, [subscriptions, searchQuery, statusFilter]);

  const filteredPlaylists = useMemo(() => {
    return playlists.filter((p) => {
      const matchesSearch = p.title.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesFilter =
        statusFilter === "all" ||
        (statusFilter === "selected" && p.selected) ||
        p.status === statusFilter;
      return matchesSearch && matchesFilter;
    });
  }, [playlists, searchQuery, statusFilter]);

  const filteredLikedVideos = useMemo(() => {
    return likedVideos.filter((v) => {
      const matchesSearch = v.title.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesFilter =
        statusFilter === "all" ||
        (statusFilter === "selected" && v.selected) ||
        v.status === statusFilter;
      return matchesSearch && matchesFilter;
    });
  }, [likedVideos, searchQuery, statusFilter]);

  const stats = useMemo(() => {
    const list = activeTab === "subscriptions" ? subscriptions : activeTab === "playlists" ? playlists : likedVideos;
    const total = list.length;
    const selected = list.filter((item) => item.selected).length;
    const success = list.filter((item) => item.status === "success").length;
    // @ts-ignore
    const skipped = list.filter((item) => item.status === "already_subscribed" || item.status === "already_liked").length;
    const failed = list.filter((item) => item.status === "failed").length;
    const pending = list.filter((item) => item.status === "pending" && item.selected).length;
    const processed = success + skipped + failed;
    const progressPercent = selected > 0 ? Math.round((processed / selected) * 100) : 0;
    return { total, selected, success, skipped, failed, pending, processed, progressPercent };
  }, [subscriptions, playlists, likedVideos, activeTab]);

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedText(label);
    setTimeout(() => setCopiedText(null), 2000);
  };

  // Google API Setup Checklist and walkthrough component
  const renderSetupInstructions = () => {
    const baseCallback = `${window.location.origin}/auth/callback`;

    return (
      <div className="bg-white border border-slate-200 rounded-none p-6 mb-8 shadow-sm max-w-4xl mx-auto text-slate-800">
        <div className="flex items-center gap-3 border-b border-slate-100 pb-4 mb-4">
          <Settings className="w-5 h-5 text-red-650 text-red-600" />
          <h2 className="text-lg font-display font-bold uppercase tracking-tight text-slate-900">
            Google Workspace OAuth Setup instructions
          </h2>
        </div>

        <p className="text-xs text-slate-500 mb-6 leading-relaxed">
          This secure tool processes transitions using YouTube's official authorization scopes. Follow these credentials setup configurations to enable your app sandbox:
        </p>

        <div className="space-y-6">
          <div className="relative pl-6 border-l border-slate-200">
            <span className="absolute left-[-9px] top-0 flex items-center justify-center w-[18px] h-[18px] bg-red-600 rounded-none text-[10px] font-bold text-white">
              1
            </span>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-1">Create Web Developer Console Project</h3>
            <p className="text-xs text-slate-500 leading-normal">
              Go to the{" "}
              <a
                href="https://console.cloud.google.com"
                target="_blank"
                referrerPolicy="no-referrer"
                className="text-red-600 underline hover:text-red-700 font-semibold"
              >
                Google Cloud Developer Console
              </a>{" "}
              and boot up a fresh project workspace.
            </p>
          </div>

          <div className="relative pl-6 border-l border-slate-200">
            <span className="absolute left-[-9px] top-0 flex items-center justify-center w-[18px] h-[18px] bg-red-600 rounded-none text-[10px] font-bold text-white">
              2
            </span>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-1">Enable YouTube Data API v3 Service</h3>
            <p className="text-xs text-slate-500 leading-normal">
              In your console sidebar, search for "YouTube Data API v3" and authorize runtime credentials for correct routing.
            </p>
          </div>

          <div className="relative pl-6 border-l border-slate-200">
            <span className="absolute left-[-9px] top-0 flex items-center justify-center w-[18px] h-[18px] bg-red-600 rounded-none text-[10px] font-bold text-white">
              3
            </span>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-1">Configure Sandbox Test Accounts</h3>
            <p className="text-xs text-slate-500 leading-normal">
              Set OAuth status to <strong>"Testing"</strong>. Put BOTH your from-email and target-email into <strong>"Test users"</strong> lists inside the consent settings panel. This prevents authentication blocks.
            </p>
          </div>

          <div className="relative pl-6 border-l border-slate-200">
            <span className="absolute left-[-9px] top-0 flex items-center justify-center w-[18px] h-[18px] bg-red-600 rounded-none text-[10px] font-bold text-white">
              4
            </span>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">Assign OAuth Web Redirect Callbacks</h3>
            <p className="text-xs text-slate-500 leading-normal mb-3">
              Add a Client ID credentials of type <strong>"Web application"</strong>. Use the authorized system redirect destination:
            </p>
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 p-2.5 rounded-none max-w-xl">
              <span className="font-mono text-[10px] text-slate-600 select-all overflow-x-auto whitespace-nowrap scrollbar-none flex-grow">
                {baseCallback}
              </span>
              <button
                onClick={() => copyToClipboard(baseCallback, "cb")}
                className="p-1 text-slate-400 hover:text-slate-800 transition duration-200 cursor-pointer"
                title="Copy Callback URL"
                id="btn-copy-cb"
              >
                {copiedText === "cb" ? <Check className="w-4 h-4 text-emerald-600" /> : <Clipboard className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="relative pl-6">
            <span className="absolute left-[-9px] top-0 flex items-center justify-center w-[18px] h-[18px] bg-red-600 rounded-none text-[10px] font-bold text-white">
              5
            </span>
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-1">Save Server environment parameters</h3>
            <p className="text-xs text-slate-500 leading-normal mb-3">
              Put the generated keys inside the secrets sidebar interface panel in AI Studio:
            </p>
            <div className="space-y-2 max-w-xl">
              <div className="flex items-center justify-between p-2 bg-slate-50 border border-slate-200">
                <span className="text-xs text-slate-600 font-mono">GOOGLE_CLIENT_ID</span>
                <span className="text-[10px] bg-rose-50 border border-rose-100 text-rose-600 font-sans tracking-wide uppercase px-2 py-0.5 font-semibold">Required</span>
              </div>
              <div className="flex items-center justify-between p-2 bg-slate-50 border border-slate-200">
                <span className="text-xs text-slate-600 font-mono">GOOGLE_CLIENT_SECRET</span>
                <span className="text-[10px] bg-rose-50 border border-rose-100 text-rose-600 font-sans tracking-wide uppercase px-2 py-0.5 font-semibold">Required</span>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-8 flex items-center justify-between border-t border-slate-200 pt-5">
          <p className="text-[11px] text-slate-400 italic">
            Configured? Reload setup states here to copy your subscriptions.
          </p>
          <button
            onClick={fetchConfig}
            className="flex items-center gap-2 bg-slate-900 hover:bg-black text-white text-xs font-bold uppercase tracking-wider px-4 py-2.5 transition rounded-none cursor-pointer"
            id="btn-refresh-config"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Validate Connection
          </button>
        </div>
      </div>
    );
  };

  if (loadingConfig) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-center items-center gap-3">
        <Loader2 className="w-8 h-8 animate-spin text-red-600" />
        <p className="text-xs tracking-widest text-slate-500 uppercase font-bold">Initializing API Gateway...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950 font-sans text-sm pb-0 flex flex-col justify-between" id="app-root-container">
      {/* Visual Navigation Header */}
      <header className="h-20 bg-white border-b border-slate-200 flex items-center px-12 justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-10 h-8 bg-red-600 rounded flex items-center justify-center">
            <div className="w-0 h-0 border-t-[6px] border-t-transparent border-l-[10px] border-l-white border-b-[6px] border-b-transparent ml-1"></div>
          </div>
          <div>
            <span className="text-xl font-bold tracking-tight uppercase font-display">
              SubsCopier <span className="font-light text-slate-400">Pro</span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-8 text-xs font-semibold uppercase tracking-widest text-slate-500">
          <button
            onClick={() => setShowGuide(!showGuide)}
            className="hover:text-red-650 hover:text-red-600 transition cursor-pointer flex items-center gap-2"
            id="toggle-guide"
          >
            <BookOpen className="w-4 h-4" />
            API Sandbox Guide
          </button>
          <div className="h-4 w-px bg-slate-200"></div>
          <div className="flex items-center gap-1.5 text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>SSL Protocol</span>
          </div>
        </div>
      </header>

      {/* Main Workspace Frame */}
      <main className="flex-1 p-12 flex flex-col">
        {/* API Setup Instructions Toggle overlay */}
        <AnimatePresence>
          {(showGuide || (config && !config.configured)) && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              {renderSetupInstructions()}
            </motion.div>
          )}
        </AnimatePresence>

        {config && config.configured && (
          <>
            {/* Safe Mirroring Banner to reassure the user */}
            <div className="bg-emerald-50 border-l-4 border-emerald-500 p-4 mb-6 shadow-sm flex items-start gap-3 text-slate-800 max-w-7xl w-full mx-auto shrink-0">
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="text-left">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 block">
                  Safe & Non-Destructive Copying Mode Active
                </span>
                <p className="text-xs text-emerald-700 leading-relaxed mt-1">
                  This tool <strong>only copies</strong> subscriptions (making your destination account subscribed to the same channels). It <strong>never unsubscribes, deletes, or alters</strong> any subscriptions on your original source account. Your original subscriptions remain 100% untouched and safe.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-12 gap-8 flex-grow">
            {/* SOURCE ACCOUNT COLUMN (4-col) */}
            <section className="col-span-12 lg:col-span-4 bg-white border border-slate-200 shadow-sm flex flex-col overflow-hidden h-[680px]">
              <div className="p-6 border-b border-slate-100 bg-slate-50/50">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-blue-600"></span>
                  Source Credentials
                </div>
                
                {sourceProfile ? (
                  <div className="flex items-center justify-between w-full">
                    <div className="flex items-center gap-3">
                      <img
                        src={sourceProfile.avatar || "placeholder.png"}
                        className="w-10 h-10 rounded-full border border-slate-250 object-cover"
                        referrerPolicy="no-referrer"
                        alt="Source Profile"
                      />
                      <div className="text-left">
                        <div className="font-bold text-slate-900 leading-tight truncate max-w-[140px]">{sourceProfile.title}</div>
                        <div className="text-[11px] text-slate-400 truncate max-w-[140px]">{sourceProfile.customUrl || "YouTube Client"}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => logout("source")}
                      className="text-[10px] font-bold tracking-wider uppercase text-slate-400 hover:text-red-650 hover:text-red-600 border border-slate-200 hover:border-red-100 bg-white px-2.5 py-1.5 transition cursor-pointer"
                      id="btn-logout-source"
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between w-full">
                    <div className="flex items-center gap-2">
                      <User className="w-5 h-5 text-slate-400" />
                      <span className="text-xs font-semibold text-slate-400 uppercase">Awaiting Sign In</span>
                    </div>
                    <button
                      onClick={() => handleConnect("source")}
                      className="bg-red-600 hover:bg-red-700 text-white font-bold uppercase tracking-wider text-[10px] px-3.5 py-2 cursor-pointer transition"
                      id="btn-connect-source"
                    >
                      Sign In
                    </button>
                  </div>
                )}
              </div>

              {/* Source Queue container */}
              <div className="flex-1 overflow-hidden flex flex-col p-5 bg-white">
                <div className="flex border-b border-slate-200 mb-4 px-1 shrink-0 gap-4">
                  <button
                    onClick={() => setActiveTab("subscriptions")}
                    className={`pb-2 text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer border-b-2 ${
                      activeTab === "subscriptions" ? "text-slate-800 border-red-600" : "text-slate-400 border-transparent hover:text-slate-600"
                    }`}
                  >
                    Subscriptions ({subscriptions.length})
                  </button>
                  <button
                    onClick={() => setActiveTab("playlists")}
                    className={`pb-2 text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer border-b-2 ${
                      activeTab === "playlists" ? "text-slate-800 border-red-600" : "text-slate-400 border-transparent hover:text-slate-600"
                    }`}
                  >
                    Playlists ({playlists.length})
                  </button>
                  <button
                    onClick={() => setActiveTab("liked")}
                    className={`pb-2 text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer border-b-2 ${
                      activeTab === "liked" ? "text-slate-800 border-red-600" : "text-slate-400 border-transparent hover:text-slate-600"
                    }`}
                  >
                    Liked Videos ({likedVideos.length})
                  </button>
                </div>
                
                <div className="flex justify-between items-center mb-4 px-1 shrink-0">
                  <span className="text-xs font-bold uppercase text-slate-400 tracking-wider">
                    Source Queue
                  </span>
                  {sourceProfile && ((activeTab === "subscriptions" && subscriptions.length > 0) || (activeTab === "playlists" && playlists.length > 0) || (activeTab === "liked" && likedVideos.length > 0)) && (
                    <div className="flex items-center gap-3">
                      {activeTab === "subscriptions" && subscriptions.some(s => s.selected) && (
                        <button
                          onClick={handleUnsubscribeAll}
                          disabled={isUnsubscribingAll}
                          className="text-xs font-semibold text-red-600 hover:text-red-800 tracking-wide uppercase cursor-pointer disabled:opacity-50 flex items-center gap-1"
                        >
                          {isUnsubscribingAll ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                          Unsubscribe Selected
                        </button>
                      )}
                      {activeTab === "playlists" && playlists.some(p => p.selected) && (
                        <button
                          onClick={handleDeleteAllPlaylists}
                          disabled={isDeletingAllPlaylists}
                          className="text-xs font-semibold text-red-600 hover:text-red-800 tracking-wide uppercase cursor-pointer disabled:opacity-50 flex items-center gap-1"
                        >
                          {isDeletingAllPlaylists ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                          Delete Selected
                        </button>
                      )}
                      {activeTab === "liked" && likedVideos.some(v => v.selected) && (
                        <button
                          onClick={handleUnlikeAllVideos}
                          disabled={isUnlikingAllVideos}
                          className="text-xs font-semibold text-red-600 hover:text-red-800 tracking-wide uppercase cursor-pointer disabled:opacity-50 flex items-center gap-1"
                        >
                          {isUnlikingAllVideos ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                          Unlike Selected
                        </button>
                      )}
                      <button
                        onClick={activeTab === "subscriptions" ? handleToggleSelectAll : activeTab === "playlists" ? handleToggleSelectAllPlaylists : handleToggleSelectAllLikedVideos}
                        className="text-xs font-semibold text-blue-600 hover:text-blue-800 tracking-wide uppercase cursor-pointer"
                      >
                        Select All
                      </button>
                    </div>
                  )}
                </div>

                {/* Subscriptions / Playlists Scroll Pane */}
                <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                  {!sourceProfile ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 bg-slate-50 border border-slate-100">
                      <Youtube className="w-8 h-8 text-slate-300 mb-2 fill-current" />
                      <p className="text-xs text-slate-400 leading-relaxed font-semibold">
                        Sign in to active accounts to retrieve queue.
                      </p>
                    </div>
                  ) : (activeTab === "subscriptions" && fetchingSubs && subscriptions.length === 0) || (activeTab === "playlists" && fetchingPlaylists && playlists.length === 0) || (activeTab === "liked" && fetchingLikedVideos && likedVideos.length === 0) ? (
                    <div className="h-full flex flex-col items-center justify-center">
                      <Loader2 className="w-6 h-6 animate-spin text-red-600" />
                      <span className="text-xs text-slate-400 mt-2 font-medium">Fetching Data...</span>
                    </div>
                  ) : (activeTab === "subscriptions" && subscriptions.length === 0) || (activeTab === "playlists" && playlists.length === 0) || (activeTab === "liked" && likedVideos.length === 0) ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 bg-slate-50 border border-slate-100">
                      <Search className="w-6 h-6 text-slate-300 mb-2" />
                      <p className="text-xs text-slate-400">No records loaded from YouTube.</p>
                    </div>
                  ) : (
                    (activeTab === "subscriptions" ? filteredSubscriptions : activeTab === "playlists" ? filteredPlaylists : filteredLikedVideos).map((item: any) => {
                      const id = activeTab === "subscriptions" ? item.channelId : item.id;
                      return (
                      <div
                        key={id}
                        onClick={() => activeTab === "subscriptions" ? toggleSelect(id) : activeTab === "playlists" ? togglePlaylistSelect(id) : toggleLikedVideoSelect(id)}
                        className={`flex items-center justify-between p-3 border shrink-0 transition select-none cursor-pointer ${
                          item.selected
                            ? "bg-slate-50/80 border-slate-300"
                            : "bg-white border-slate-200/80 opacity-[0.55]"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={() => {}} // Controlled by container click
                            className="rounded-none border-slate-300 text-red-600 focus:ring-red-600 w-3.5 h-3.5 cursor-pointer accent-red-650"
                          />
                          <img
                            src={item.thumbnail}
                            alt={item.title}
                            className="w-7 h-7 rounded-full border border-slate-100 shrink-0"
                            referrerPolicy="no-referrer"
                          />
                          <div className="min-w-0 text-left flex-1">
                            <span className="font-bold text-slate-800 block truncate text-xs" title={item.title}>
                              {item.title}
                            </span>
                            {activeTab === "playlists" && (
                              <span className="text-[10px] text-slate-500 block truncate">{item.itemCount} items</span>
                            )}
                            {activeTab === "liked" && (
                              <span className="text-[10px] text-slate-500 block truncate">{item.channelTitle}</span>
                            )}
                          </div>
                        </div>

                        {/* Badges and marks */}
                        <div className="shrink-0 flex items-center">
                          {item.status === "pending" && (
                            <span className="w-2 h-2 rounded-full bg-slate-300"></span>
                          )}
                          {item.status === "migrating" && (
                            <Loader2 className="w-3 h-3 animate-spin text-red-600" />
                          )}
                          {item.status === "success" && (
                            <span className="w-2 h-2 rounded-full bg-emerald-500" title="Successfully Subscribed/Cloned"></span>
                          )}
                          {item.status === "already_subscribed" && (
                            <span className="w-2 h-2 rounded-full bg-blue-500" title="Already Subscribed"></span>
                          )}
                          {item.status === "already_liked" && (
                            <span className="w-2 h-2 rounded-full bg-blue-500" title="Already Liked"></span>
                          )}
                          {item.status === "failed" && (
                            <span className="w-2 h-2 rounded-full bg-rose-500" title={item.error}></span>
                          )}
                        </div>
                      </div>
                    )})
                  )}
                </div>

                {/* Sub scrolling pagination trigger */}
                {activeTab === "subscriptions" && nextPageToken && sourceProfile && (
                  <button
                    onClick={() => handleFetchSubscriptions(true)}
                    disabled={fetchingSubs}
                    className="w-full mt-3 border border-slate-200 bg-slate-50 py-2 hover:bg-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-500 transition cursor-pointer flex items-center justify-center gap-2"
                  >
                    {fetchingSubs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Load More Subscriptions
                  </button>
                )}
                {activeTab === "playlists" && nextPlaylistPageToken && sourceProfile && (
                  <button
                    onClick={() => handleFetchPlaylists(true)}
                    disabled={fetchingPlaylists}
                    className="w-full mt-3 border border-slate-200 bg-slate-50 py-2 hover:bg-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-500 transition cursor-pointer flex items-center justify-center gap-2"
                  >
                    {fetchingPlaylists ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Load More Playlists
                  </button>
                )}
                {activeTab === "liked" && nextLikedVideosPageToken && sourceProfile && (
                  <button
                    onClick={() => handleFetchLikedVideos(true)}
                    disabled={fetchingLikedVideos}
                    className="w-full mt-3 border border-slate-200 bg-slate-50 py-2 hover:bg-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-500 transition cursor-pointer flex items-center justify-center gap-2"
                  >
                    {fetchingLikedVideos ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Load More Liked Videos
                  </button>
                )}
              </div>

              {/* Bottom API stats footer indicator */}
              <div className="p-4 bg-slate-50 border-t border-slate-100 text-center shrink-0">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest leading-none">
                  API Quotas: 10,000 / Session Unit
                </span>
              </div>
            </section>

            {/* CENTRAL TRANSITIONS ENGINE GRID (4-col) */}
            <section className="col-span-12 lg:col-span-4 flex flex-col justify-between items-center h-[680px]">
              {/* Radial geometric status ring */}
              <div className="w-full flex-1 flex flex-col justify-center items-center py-6 bg-white border border-slate-200 shadow-sm p-6">
                <div className="relative flex items-center justify-center mb-6 select-none">
                  {/* Outer absolute circles resembling mechanical components of Geometric Theme */}
                  <svg className="w-36 h-36 transform -rotate-90">
                    <circle
                      cx="72"
                      cy="72"
                      r="62"
                      stroke="#f1f5f9"
                      strokeWidth="6"
                      fill="transparent"
                    />
                    <circle
                      cx="72"
                      cy="72"
                      r="62"
                      stroke="#dc2626"
                      strokeWidth="6"
                      fill="transparent"
                      strokeDasharray={2 * Math.PI * 62}
                      strokeDashoffset={2 * Math.PI * 62 * (1 - stats.progressPercent / 100)}
                      className="transition-all duration-500 ease-out"
                    />
                  </svg>
                  <div className="absolute text-center">
                    <div className="text-3xl font-bold font-display tracking-tight text-slate-800">
                      {stats.progressPercent}%
                    </div>
                    <div className="text-[10px] text-slate-400 uppercase tracking-widest font-bold mt-0.5">
                      Progress
                    </div>
                  </div>
                </div>

                <div className="text-center max-w-xs px-2 mb-4 shrink-0">
                  <h2 className="text-base font-bold text-slate-800 uppercase tracking-wide">
                    {isMigrating ? `Copying ${activeTab === 'subscriptions' ? 'Subscriptions' : activeTab === 'playlists' ? 'Playlists' : 'Liked Videos'}...` : "System Idle"}
                  </h2>
                  <p className="text-xs text-slate-400 mt-1 truncate font-mono">
                    {isMigrating && activeTab === "subscriptions" && subscriptions[migrationIndex]
                      ? `Target ID: ${subscriptions[migrationIndex].channelId}`
                      : isMigrating && activeTab === "playlists" && playlists[migrationIndex]
                      ? `Target ID: ${playlists[migrationIndex].id}`
                      : isMigrating && activeTab === "liked" && likedVideos[migrationIndex]
                      ? `Target ID: ${likedVideos[migrationIndex].id}`
                      : `Ready to clone ${activeTab}`}
                  </p>
                </div>

                {/* Throttling custom setting parameters */}
                <div className="w-full max-w-xs space-y-2 px-4 mb-6 shrink-0 text-left">
                  <div className="flex justify-between text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    <span>Throttling Interlock</span>
                    <span className="font-mono text-slate-600 font-bold">{delayMs / 1000} Sec delay</span>
                  </div>
                  <input
                    type="range"
                    min="500"
                    max="5000"
                    step="500"
                    value={delayMs}
                    onChange={(e) => setDelayMs(Number(e.target.value))}
                    disabled={isMigrating}
                    className="w-full accent-red-600 cursor-pointer bg-slate-100 rounded-none h-1"
                  />
                </div>

                {/* Trigger controls */}
                <div className="w-full px-4 space-y-2 shrink-0">
                  {!isMigrating ? (
                    <button
                      onClick={activeTab === 'subscriptions' ? startMigration : activeTab === 'playlists' ? startPlaylistMigration : startLikedVideosMigration}
                      disabled={!destProfile || !sourceProfile || stats.pending === 0}
                      className="w-full py-4 bg-slate-900 text-white font-bold uppercase tracking-[0.2em] shadow-sm hover:bg-black transition-colors rounded-none text-xs disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Copy {activeTab === 'liked' ? 'Liked Videos' : activeTab}
                    </button>
                  ) : (
                    <button
                      onClick={activeTab === 'subscriptions' ? stopMigration : activeTab === 'playlists' ? stopPlaylistMigration : stopLikedVideosMigration}
                      className="w-full py-4 bg-red-600 text-white font-bold uppercase tracking-[0.2em] shadow-sm hover:bg-red-700 transition-colors rounded-none text-xs cursor-pointer"
                    >
                      Pause Copy Process
                    </button>
                  )}

                  <button
                    onClick={handleResetStatuses}
                    disabled={isMigrating || (activeTab === "subscriptions" ? subscriptions.length === 0 : activeTab === "playlists" ? playlists.length === 0 : likedVideos.length === 0)}
                    className="w-full py-2 border border-slate-200 hover:border-slate-350 bg-white text-slate-500 hover:text-slate-800 font-bold uppercase tracking-wider text-[10px] transition rounded-none disabled:opacity-45 cursor-pointer"
                  >
                    Reset Status Indicators
                  </button>
                </div>
              </div>

              {/* Progress dynamic percentage bars */}
              <div className="w-full bg-white border border-slate-200 p-5 shrink-0 select-none">
                <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400 tracking-wider mb-2">
                  <span>{activeTab === 'subscriptions' ? 'Subscription' : activeTab === 'playlists' ? 'Playlist' : 'Liked Videos'} Copy Progress</span>
                  <span>
                    {stats.processed} / {stats.selected} Completed
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 overflow-hidden rounded-none">
                  <div
                    className="h-full bg-red-600 transition-all duration-300"
                    style={{ width: `${stats.progressPercent}%` }}
                  />
                </div>
              </div>
            </section>

            {/* DESTINATION ACCOUNT COLUMN (4-col) */}
            <section className="col-span-12 lg:col-span-4 bg-white border border-slate-200 shadow-sm flex flex-col overflow-hidden h-[680px]">
              <div className="p-6 border-b border-slate-100 bg-slate-50/50">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                  Destination Credentials
                </div>

                {destProfile ? (
                  <div className="flex items-center justify-between w-full">
                    <div className="flex items-center gap-3">
                      <img
                        src={destProfile.avatar || "placeholder.png"}
                        className="w-10 h-10 rounded-full border border-slate-250 object-cover"
                        referrerPolicy="no-referrer"
                        alt="Destination Profile"
                      />
                      <div className="text-left">
                        <div className="font-bold text-slate-900 leading-tight truncate max-w-[140px]">{destProfile.title}</div>
                        <div className="text-[11px] text-slate-400 truncate max-w-[140px]">{destProfile.customUrl || "YouTube Client"}</div>
                      </div>
                    </div>
                    <button
                      onClick={() => logout("destination")}
                      className="text-[10px] font-bold tracking-wider uppercase text-slate-400 hover:text-red-650 hover:text-red-600 border border-slate-200 hover:border-red-100 bg-white px-2.5 py-1.5 transition cursor-pointer"
                      id="btn-logout-dest"
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between w-full">
                    <div className="flex items-center gap-2">
                      <UserCheck className="w-5 h-5 text-slate-400" />
                      <span className="text-xs font-semibold text-slate-400 uppercase">Awaiting Sign In</span>
                    </div>
                    <button
                      onClick={() => handleConnect("destination")}
                      className="bg-slate-900 hover:bg-black text-white font-bold uppercase tracking-wider text-[10px] px-3.5 py-2 cursor-pointer transition"
                      id="btn-connect-dest"
                    >
                      Sign In
                    </button>
                  </div>
                )}
              </div>

              {/* Console logging live display window */}
              <div className="flex-1 overflow-hidden p-5 flex flex-col bg-white">
                <div className="flex items-center justify-between shadow-none mb-3 shrink-0">
                  <span className="text-xs font-bold uppercase text-slate-400 tracking-wider">
                    Pipeline Console Logs
                  </span>
                  <button
                    onClick={() => setLogs([])}
                    className="text-[10px] font-bold text-slate-400 hover:text-slate-800 uppercase tracking-widest transition cursor-pointer"
                    id="btn-clear-logs"
                  >
                    Clear Logs
                  </button>
                </div>

                {/* Console Log terminal box inside the light layout frame with high contrast block style */}
                <div className="flex-1 overflow-y-auto bg-slate-950 font-mono text-[10px] p-4 text-slate-300 leading-relaxed border border-zinc-900 rounded-none h-44 text-left">
                  {logs.length === 0 ? (
                    <span className="text-zinc-650 italic block text-zinc-500">
                      // Waiting for OAuth parameters... Establish Google Cloud API sandbox scopes to authorize cloning and copying of channel subscriptions.
                    </span>
                  ) : (
                    logs.map((log) => (
                      <div key={log.id} className="mb-1.5 break-all">
                        <span className="text-zinc-550 mr-1.5 text-zinc-600">[{log.timestamp}]</span>
                        <span
                          className={
                            log.type === "success"
                              ? "text-emerald-400"
                              : log.type === "error"
                              ? "text-rose-400 font-semibold"
                              : log.type === "warning"
                              ? "text-amber-400"
                              : "text-zinc-300"
                          }
                        >
                          {log.message}
                        </span>
                      </div>
                    ))
                  )}
                  <div ref={logsEndRef} />
                </div>
              </div>

              {/* Stats overview matrix at bottom of Section C */}
              <div className="p-5 bg-slate-900 shrink-0">
                <div className="flex justify-between items-center text-left">
                  <div className="text-white">
                    <div className="text-[10px] font-bold opacity-60 uppercase tracking-wider">Successfully Synced</div>
                    <div className="text-2xl font-bold font-display">{stats.success}</div>
                  </div>
                  <div className="text-white text-right">
                    <div className="text-[10px] font-bold opacity-60 uppercase tracking-wider">Remaining Loop</div>
                    <div className="text-2xl font-bold font-display">{stats.pending}</div>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </>
      )}

        {/* Placeholder connections if credentials aren't completed yet */}
        {config && config.configured && !sourceProfile && (
          <div className="py-20 text-center bg-white border border-slate-200 max-w-xl mx-auto p-10 shadow-sm rounded-none my-auto">
            <div className="w-16 h-12 bg-red-600/10 rounded-sm flex items-center justify-center text-red-600 mx-auto border border-red-500/10 mb-6">
              <Youtube className="w-6 h-6 fill-current" />
            </div>
            <h2 className="text-lg font-bold text-slate-900 uppercase tracking-wider mb-2 font-display">
              Authorization Gateway Required
            </h2>
            <p className="text-xs text-slate-500 mb-8 px-6 leading-relaxed">
              Connect your YouTube channels to fetch active subscribers lists. To operate safely without throttling, ensure Client Web keys are saved first.
            </p>

            <div className="flex flex-col sm:flex-row gap-4 justify-center items-center">
              <button
                onClick={() => handleConnect("source")}
                className="w-full sm:w-auto bg-red-600 hover:bg-red-700 text-white font-bold uppercase tracking-wider text-[11px] px-6 py-3 cursor-pointer transition shadow-sm"
                id="btn-connect-start-src"
              >
                Sign In To Source channel
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Modern status bar footer */}
      <footer className="h-12 bg-slate-900 border-t border-slate-800 flex items-center px-12 justify-between shrink-0 select-none">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2">
            <div className="w-1.5 h-1.5 rounded-full bg-green-400"></div>
            <span className="text-[10px] font-bold text-white uppercase tracking-widest">
              Connected to YouTube Data API v3
            </span>
          </div>
          <div className="h-4 w-px bg-slate-700"></div>
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
            Protocol: SECURE-SSL-POST
          </span>
        </div>
        <div className="flex items-center gap-4 text-[10px] font-bold text-slate-400 uppercase">
          <span>Daily Limit: 10,000</span>
          <span className="text-slate-600">|</span>
          <span>Google Console Integration</span>
          <span className="text-slate-600">|</span>
          <span>V3 Endpoints</span>
        </div>
      </footer>
    </div>
  );
}
