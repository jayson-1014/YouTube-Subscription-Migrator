import express from "express";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Cache mapped as `code` -> Promise<{ role: string, tokens: any, profile: any }>
  const oauthCache = new Map<string, Promise<{ role: string; tokens: any; profile: any }>>();

  // Fallback pool for polling: stateId -> tokens, profile, or error
  const oauthPendingPool = new Map<string, { role: string; tokens?: any; profile?: any; error?: string }>();

  // Helper to retrieve normalized and sanitised environment variables
  const getCleanEnv = (key: string): string => {
    return (process.env[key] || "").trim().replace(/^["']|["']$/g, "");
  };

  // 1. Health and config check routes
  app.get("/api/config", (req, res) => {
    const clientId = getCleanEnv("GOOGLE_CLIENT_ID");
    const clientSecret = getCleanEnv("GOOGLE_CLIENT_SECRET");
    const isConfigured = !!(clientId && clientSecret);
    res.json({
      configured: isConfigured,
      clientId: clientId,
      appUrl: process.env.APP_URL || "",
    });
  });

  // Polling endpoint for clients that lose window.opener reference due to COOP / cross-origin shifts
  app.get("/api/auth/poll", (req, res) => {
    const { stateId } = req.query;
    if (!stateId || typeof stateId !== "string") {
      return res.status(400).json({ error: "Missing stateId parameter" });
    }

    const data = oauthPendingPool.get(stateId);
    if (!data) {
      return res.json({ status: "pending" });
    }

    if (data.tokens || data.profile || data.error) {
      res.json({ status: "completed", ...data });
      // Delete from memory after successful retrieval to prevent memory leak
      oauthPendingPool.delete(stateId);
    } else {
      res.json({ status: "pending" });
    }
  });

  // 2. Generate Google OAuth authorization URL
  app.get("/api/auth/url", (req, res) => {
    const { role, redirectUri } = req.query;

    if (!role || !redirectUri) {
      return res.status(400).json({ error: "Missing role or redirectUri parameter" });
    }

    const clientId = getCleanEnv("GOOGLE_CLIENT_ID");
    const clientSecret = getCleanEnv("GOOGLE_CLIENT_SECRET");
    if (!clientId || !clientSecret) {
      return res.status(500).json({ error: "Google OAuth credentials are not configured" });
    }

    // Generate a unique stateId
    const stateId = `${role}_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;

    // Embed the role and base64 encoded redirectUri in the state parameter
    const stateObj = {
      role: role as string,
      redirectUri: redirectUri as string,
      stateId,
    };
    const stateStr = Buffer.from(JSON.stringify(stateObj)).toString("base64url");

    // Scope rules: 
    // Destination and Source both need full permissions if they want to unsubscribe/subscribe
    const scope = "https://www.googleapis.com/auth/youtube";

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri as string,
      response_type: "code",
      scope: scope,
      state: stateStr,
      access_type: "offline",
      prompt: "consent",
    });

    const authorizeUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    
    // Register in memory pool
    oauthPendingPool.set(stateId, { role: role as string });

    res.json({ url: authorizeUrl, stateId });
  });

  // 3. YouTube OAuth callback handler
  app.get(["/auth/callback", "/auth/callback/"], async (req, res) => {
    const { code, state, error: queryError } = req.query;

    console.log("[OAuth Callback] Received request with query keys:", Object.keys(req.query));

    let resolvedStateId: string | undefined = undefined;
    let resolvedRole = "";

    try {
      if (state) {
        const decodedState = JSON.parse(
          Buffer.from(state as string, "base64url").toString("utf-8")
        );
        resolvedStateId = decodedState.stateId;
        resolvedRole = decodedState.role || "";
      }
    } catch (e) {
      console.error("[OAuth Callback] Error decoding state to stateId", e);
    }

    if (queryError) {
      console.error("[OAuth Callback] Redirection query contain error:", queryError);
      if (resolvedStateId) {
        oauthPendingPool.set(resolvedStateId, {
          role: resolvedRole,
          error: (queryError as string) || "User completed flow with error"
        });
      }
      return res.send(renderAuthResultHTML({ error: queryError as string }));
    }

    if (!code || !state) {
      console.error("[OAuth Callback] Missing code or state. Code present:", !!code, "State present:", !!state);
      const errMsg = "Authorization code or state is missing";
      if (resolvedStateId) {
        oauthPendingPool.set(resolvedStateId, { role: resolvedRole, error: errMsg });
      }
      return res.status(400).send(renderAuthResultHTML({ error: errMsg }));
    }

    const cacheKey = code as string;

    try {
      // Decode state parameter
      const decodedState = JSON.parse(
        Buffer.from(state as string, "base64url").toString("utf-8")
      );
      const { role, redirectUri, stateId } = decodedState;
      console.log(`[OAuth Callback] Decoded state: role=${role}, redirectUri=${redirectUri}, stateId=${stateId}`);

      // check if we already have an active / resolved code exchange flow for this authorization code
      if (!oauthCache.has(cacheKey)) {
        console.log("[OAuth Callback] Initiating fresh token exchange since code not cached.");
        const exchangePromise = (async () => {
          const clientId = getCleanEnv("GOOGLE_CLIENT_ID");
          const clientSecret = getCleanEnv("GOOGLE_CLIENT_SECRET");

          console.log(`[OAuth Callback] Exchanging code with Google. Client ID length: ${clientId.length}, Client Secret length: ${clientSecret.length}, Redirect URI: ${redirectUri}`);

          // Exchange authorization code for access and refresh tokens
          const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              code: cacheKey,
              client_id: clientId,
              client_secret: clientSecret,
              redirect_uri: redirectUri,
              grant_type: "authorization_code",
            }),
          });

          if (!tokenResponse.ok) {
            const errorDetails = await tokenResponse.text();
            console.error("[OAuth Callback] Google returned token exchange error details:", errorDetails);
            throw new Error(`Token exchange failed: ${errorDetails}`);
          }

          const tokens = await tokenResponse.json();
          console.log("[OAuth Callback] Successfully exchanged tokens with Google.");

          // Retrieve user's YouTube Channel statistics & details
          let profile = {
            id: "",
            title: "Youtube User",
            avatar: "",
            subscriberCount: "0",
            customUrl: "",
          };

          try {
            const channelResponse = await fetch(
              "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
              {
                headers: {
                  Authorization: `Bearer ${tokens.access_token}`,
                },
              }
            );

            if (channelResponse.ok) {
              const channelData = await channelResponse.json();
              if (channelData.items && channelData.items.length > 0) {
                const channel = channelData.items[0];
                profile = {
                  id: channel.id,
                  title: channel.snippet?.title || "Unknown Channel",
                  avatar: channel.snippet?.thumbnails?.high?.url || channel.snippet?.thumbnails?.default?.url || "",
                  subscriberCount: channel.statistics?.subscriberCount || "0",
                  customUrl: channel.snippet?.customUrl || "",
                };
              }
            } else {
              // If no youtube channel, fallback to standard profile fetching via Google Userinfo
              const userinfoResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
                headers: { Authorization: `Bearer ${tokens.access_token}` },
              });
              if (userinfoResponse.ok) {
                const userInfo = await userinfoResponse.json();
                profile = {
                  id: userInfo.id || "",
                  title: userInfo.name || "Google User",
                  avatar: userInfo.picture || "",
                  subscriberCount: "0",
                  customUrl: "",
                };
              }
            }
          } catch (profileError) {
            console.error("Profile fetching failed:", profileError);
          }

          return { role, tokens, profile };
        })();

        // Cache the promise so concurrent duplicate attempts await the exact same flow
        oauthCache.set(cacheKey, exchangePromise);

        // Delete cache entry after 5 minutes to release RAM
        setTimeout(() => {
          oauthCache.delete(cacheKey);
        }, 300000);
      }

      // Await cached/active code exchange flow promise
      const result = await oauthCache.get(cacheKey)!;

      // Save to polling pool so that if window.opener is null, client can still poll the result
      if (stateId) {
        oauthPendingPool.set(stateId, {
          role: result.role,
          tokens: result.tokens,
          profile: result.profile
        });
      }

      return res.send(renderAuthResultHTML(result));

    } catch (e: any) {
      console.error("Auth handler error:", e);
      const errMsg = e.message || "Unknown auth handler error";
      if (resolvedStateId) {
        oauthPendingPool.set(resolvedStateId, {
          role: resolvedRole,
          error: errMsg
        });
      }
      return res.send(renderAuthResultHTML({ error: errMsg }));
    }
  });

  // Helper to execute a Google API call with automatic token refresh on 401
  const runWithAuth = async (
    accessToken: string | undefined,
    refreshToken: string | undefined,
    apiCall: (token: string) => Promise<Response>
  ): Promise<{ response: Response; newTokens?: any }> => {
    // 1. Try with the existing access token
    if (accessToken) {
      const res = await apiCall(accessToken).catch((err) => {
        console.error("[runWithAuth] Network error during initial API call:", err);
        return new Response(JSON.stringify({ error: err.message }), { status: 502 });
      });
      if (res.status !== 401) {
        return { response: res };
      }
    }

    // 2. If 401 Unauthorized (or token was missing), attempt a refresh if we have a refresh token
    if (refreshToken) {
      console.log("[Token Autorefresh] Access token missing or returned 401. Refreshing via refresh_token...");
      try {
        const clientId = getCleanEnv("GOOGLE_CLIENT_ID");
        const clientSecret = getCleanEnv("GOOGLE_CLIENT_SECRET");
        if (!clientId || !clientSecret) {
          throw new Error("Missing Google OAuth credentials");
        }

        const refreshResponse = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshToken,
            grant_type: "refresh_token",
          }),
        });

        if (refreshResponse.ok) {
          const refreshData = await refreshResponse.json();
          const newAccessToken = refreshData.access_token;
          if (newAccessToken) {
            console.log("[Token Autorefresh] Token refreshed successfully!");
            // Retry the original API call with the new token
            const retryRes = await apiCall(newAccessToken);
            return {
              response: retryRes,
              newTokens: {
                access_token: newAccessToken,
                refresh_token: refreshData.refresh_token || refreshToken, // fallback if not rotated by Google
                expires_in: refreshData.expires_in,
                token_type: refreshData.token_type || "Bearer",
                scope: refreshData.scope,
              }
            };
          }
        } else {
          const errDetails = await refreshResponse.text();
          console.error("[Token Autorefresh] Google token refresh failed response:", errDetails);
        }
      } catch (refError) {
        console.error("[Token Autorefresh] Exception during token refresh:", refError);
      }
    }

    // 3. If refresh failed or was not possible, retry/return the original failed response
    if (accessToken) {
      const originalRes = await apiCall(accessToken).catch(() => {
        return new Response(JSON.stringify({ error: "Unauthorized endpoint call failed" }), { status: 401 });
      });
      return { response: originalRes };
    } else {
      return {
        response: new Response(
          JSON.stringify({
            error: {
              code: 401,
              message: "Request had invalid authentication credentials or was missing tokens.",
              status: "UNAUTHENTICATED"
            }
          }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        ),
      };
    }
  };

  // 4. Proxy API to fetch Source account subscriptions
  app.post("/api/youtube/list-subscriptions", async (req, res) => {
    const { token, refreshToken, pageToken } = req.body;

    if (!token && !refreshToken) {
      return res.status(400).json({ error: "Access token or refresh token is required" });
    }

    try {
      const urlParams = new URLSearchParams({
        part: "snippet,contentDetails",
        mine: "true",
        maxResults: "50",
      });

      if (pageToken) {
        urlParams.append("pageToken", pageToken);
      }

      // Fetch subscriptions sorted alphabetically by channel title
      urlParams.append("order", "alphabetical");

      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(
          `https://www.googleapis.com/youtube/v3/subscriptions?${urlParams.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${activeToken}`,
            },
          }
        );
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({
          error: "Failed to fetch subscriptions from YouTube API",
          details: errText,
          newTokens,
        });
      }

      const data = await response.json();
      if (newTokens) {
        data.newTokens = newTokens;
      }
      res.json(data);
    } catch (error: any) {
      console.error("Fetch subscriptions proxy error:", error);
      res.status(500).json({ error: "Proxy server error", details: error.message });
    }
  });

  // 5. Proxy API to Subscribe a channel on the Destination account
  app.post("/api/youtube/subscribe", async (req, res) => {
    const { token, refreshToken, channelId } = req.body;

    if ((!token && !refreshToken) || !channelId) {
      return res.status(400).json({ error: "Access token/refresh token and channelId are required" });
    }

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(
          "https://www.googleapis.com/youtube/v3/subscriptions?part=snippet",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${activeToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              snippet: {
                resourceId: {
                  kind: "youtube#channel",
                  channelId: channelId,
                },
              },
            }),
          }
        );
      });

      // Handle custom Google API errors, including Quota errors, Rate limiting and Already Subscribed blocks
      if (!response.ok) {
        const errText = await response.text();
        let apiError: any = {};
        try {
          apiError = JSON.parse(errText);
        } catch (_) {}

        const firstErrorStr = apiError.error?.message || errText;
        const reasonStr = apiError.error?.errors?.[0]?.reason || "";

        // Custom error handling
        if (firstErrorStr.includes("already exists") || reasonStr === "subscriptionDuplicate" || firstErrorStr.includes("subscriptionAlreadyExists")) {
          return res.status(409).json({
            error: "subscriptionAlreadyExists",
            message: "Already subscribed to this channel on destination",
            newTokens,
          });
        }

        if (response.status === 403 && firstErrorStr.includes("quota")) {
          return res.status(403).json({
            error: "quotaExceeded",
            message: "Destination account reached YouTube's subscription quota/rate limit.",
            newTokens,
          });
        }

        return res.status(response.status).json({
          error: "apiError",
          message: firstErrorStr,
          newTokens,
        });
      }

      const data = await response.json();
      res.json({ success: true, data, newTokens });
    } catch (error: any) {
      console.error("Subscribe proxy error:", error);
      res.status(500).json({ error: "Proxy server error", details: error.message });
    }
  });

  // Proxy API to Unsubscribe a channel
  app.delete("/api/youtube/unsubscribe", async (req, res) => {
    const { token, refreshToken, subscriptionId } = req.body;

    if ((!token && !refreshToken) || !subscriptionId) {
      return res.status(400).json({ error: "Access token/refresh token and subscriptionId are required" });
    }

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(
          `https://www.googleapis.com/youtube/v3/subscriptions?id=${subscriptionId}`,
          {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${activeToken}`,
            },
          }
        );
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({
          error: "Failed to unsubscribe",
          details: errText,
          newTokens,
        });
      }

      res.json({ success: true, newTokens });
    } catch (error: any) {
      console.error("Unsubscribe proxy error:", error);
      res.status(500).json({ error: "Proxy server error", details: error.message });
    }
  });

  // 6. Proxy API to fetch Source account playlists
  app.post("/api/youtube/list-playlists", async (req, res) => {
    const { token, refreshToken, pageToken } = req.body;
    if (!token && !refreshToken) return res.status(400).json({ error: "Access token required" });

    try {
      const urlParams = new URLSearchParams({ part: "snippet,contentDetails", mine: "true", maxResults: "50" });
      if (pageToken) urlParams.append("pageToken", pageToken);

      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/playlists?${urlParams.toString()}`, {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) return res.status(response.status).json({ error: "API failed", details: await response.text(), newTokens });
      const data = await response.json();
      if (newTokens) data.newTokens = newTokens;
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 7. Proxy API to fetch videos in a specific playlist
  app.post("/api/youtube/list-playlist-items", async (req, res) => {
    const { token, refreshToken, playlistId, pageToken } = req.body;
    if ((!token && !refreshToken) || !playlistId) return res.status(400).json({ error: "Token and playlistId required" });

    try {
      const urlParams = new URLSearchParams({ part: "snippet", playlistId, maxResults: "50" });
      if (pageToken) urlParams.append("pageToken", pageToken);

      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/playlistItems?${urlParams.toString()}`, {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) return res.status(response.status).json({ error: "API failed", details: await response.text(), newTokens });
      const data = await response.json();
      if (newTokens) data.newTokens = newTokens;
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 8. Proxy API to create a playlist on the destination account
  app.post("/api/youtube/create-playlist", async (req, res) => {
    const { token, refreshToken, title, description } = req.body;
    if ((!token && !refreshToken) || !title) return res.status(400).json({ error: "Token and title required" });

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet", {
          method: "POST",
          headers: { Authorization: `Bearer ${activeToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ snippet: { title, description: description || "" } }),
        });
      });

      if (!response.ok) return res.status(response.status).json({ error: "API failed", details: await response.text(), newTokens });
      const data = await response.json();
      res.json({ success: true, data, newTokens });
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 9. Proxy API to insert a video into a playlist on the destination account
  app.post("/api/youtube/insert-playlist-item", async (req, res) => {
    const { token, refreshToken, playlistId, videoId } = req.body;
    if ((!token && !refreshToken) || !playlistId || !videoId) return res.status(400).json({ error: "Token, playlistId, and videoId required" });

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
          method: "POST",
          headers: { Authorization: `Bearer ${activeToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }),
        });
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({ error: "API failed", details: errText, newTokens });
      }
      const data = await response.json();
      res.json({ success: true, data, newTokens });
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 10. Proxy API to fetch Liked Videos from the source account
  app.post("/api/youtube/list-liked-videos", async (req, res) => {
    const { token, refreshToken, pageToken } = req.body;
    if (!token && !refreshToken) return res.status(400).json({ error: "Access token required" });

    try {
      const urlParams = new URLSearchParams({ part: "snippet,contentDetails", myRating: "like", maxResults: "50" });
      if (pageToken) urlParams.append("pageToken", pageToken);

      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/videos?${urlParams.toString()}`, {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) return res.status(response.status).json({ error: "API failed", details: await response.text(), newTokens });
      const data = await response.json();
      if (newTokens) data.newTokens = newTokens;
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 11. Proxy API to like a video on the destination account
  app.post("/api/youtube/like-video", async (req, res) => {
    const { token, refreshToken, videoId } = req.body;
    if ((!token && !refreshToken) || !videoId) return res.status(400).json({ error: "Token and videoId required" });

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/videos/rate?id=${videoId}&rating=like`, {
          method: "POST",
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({ error: "API failed", details: errText, newTokens });
      }
      res.json({ success: true, newTokens });
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 12. Proxy API to delete a playlist on the source account
  app.delete("/api/youtube/delete-playlist", async (req, res) => {
    const { token, refreshToken, playlistId } = req.body;
    if ((!token && !refreshToken) || !playlistId) return res.status(400).json({ error: "Token and playlistId required" });

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/playlists?id=${playlistId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({ error: "API failed", details: errText, newTokens });
      }
      res.json({ success: true, newTokens });
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // 13. Proxy API to unlike a video on the source account
  app.delete("/api/youtube/unlike-video", async (req, res) => {
    const { token, refreshToken, videoId } = req.body;
    if ((!token && !refreshToken) || !videoId) return res.status(400).json({ error: "Token and videoId required" });

    try {
      const { response, newTokens } = await runWithAuth(token, refreshToken, async (activeToken) => {
        return fetch(`https://www.googleapis.com/youtube/v3/videos/rate?id=${videoId}&rating=none`, {
          method: "POST",
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      });

      if (!response.ok) {
        const errText = await response.text();
        return res.status(response.status).json({ error: "API failed", details: errText, newTokens });
      }
      res.json({ success: true, newTokens });
    } catch (error: any) { res.status(500).json({ error: "Proxy error", details: error.message }); }
  });

  // Vite development or production routing middleware
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

// Generates beautiful callback HTML to signal authentication success or failure to the main window
function renderAuthResultHTML(data: { role?: string; tokens?: any; profile?: any; error?: string }) {
  const isError = !!data.error;

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <title>${isError ? "Authentication Failed" : "Authentication Successful"}</title>
      <style>
        body {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          background-color: #0d0d12;
          color: #f4f4f5;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          height: 100vh;
          margin: 0;
          text-align: center;
        }
        .container {
          max-width: 420px;
          padding: 24px;
          background: #18181b;
          border-radius: 12px;
          border: 1px solid #27272a;
          box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.3);
        }
        .icon-container {
          margin-bottom: 20px;
          font-size: 3rem;
        }
        .spinner {
          border: 4px solid rgba(255, 255, 255, 0.1);
          width: 42px;
          height: 42px;
          border-radius: 50%;
          border-left-color: #ef4444;
          animation: spin 1s linear infinite;
          margin: 0 auto 20px auto;
        }
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        h2 { margin: 0 0 10px 0; font-weight: 600; font-size: 1.4rem; color: ${isError ? "#ef4444" : "#10b981"}; }
        p { color: #a1a1aa; font-size: 0.95rem; margin: 0; line-height: 1.5; }
        .error-details {
          margin-top: 15px;
          padding: 8px 12px;
          background: #27272a;
          border-radius: 6px;
          font-family: monospace;
          font-size: 0.8rem;
          color: #f43f5e;
          word-break: break-all;
        }
      </style>
    </head>
    <body>
      <div class="container">
        ${
          isError
            ? `
          <div class="icon-container">⚠️</div>
          <h2>Connection Failed</h2>
          <p>We couldn't connect your Google/YouTube account. You can close this window and try again.</p>
          <div class="error-details">${data.error}</div>
        `
            : `
          <div class="spinner"></div>
          <h2>Connection Successful!</h2>
          <p>Connected YouTube account for <strong>${data.profile?.title || "User"}</strong> (${data.role === "source" ? "Source" : "Destination"}).</p>
          <p style="margin-top: 8px; font-size: 0.85rem; color: #71717a;">This window will close automatically shortly...</p>
        `
        }
      </div>

      <script>
        try {
          const authData = {
            type: ${JSON.stringify(isError ? "OAUTH_AUTH_FAILURE" : "OAUTH_AUTH_SUCCESS")},
            role: ${JSON.stringify(data.role || "")},
            tokens: ${JSON.stringify(data.tokens || null)},
            profile: ${JSON.stringify(data.profile || null)},
            error: ${JSON.stringify(data.error || "")}
          };

          if (window.opener) {
            // Signal to the parent iframe
            window.opener.postMessage(authData, '*');
            
            // Close after brief delay so user sees success state
            setTimeout(() => {
              window.close();
            }, 1200);
          } else {
            console.error("No window.opener found to signal authorization back.");
          }
        } catch (e) {
          console.error("Error communicating auth result to parent:", e);
        }
      </script>
    </body>
    </html>
  `;
}

startServer();
