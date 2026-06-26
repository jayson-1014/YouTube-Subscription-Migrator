export interface GoogleProfile {
  id: string;
  title: string;
  avatar: string;
  subscriberCount: string;
  customUrl: string;
}

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

export interface Subscription {
  id: string; // Subscription ID
  channelId: string; // Subscribed channel's ID
  title: string; // Subscribed channel's title
  thumbnail: string; // Subscribed channel's avatar thumbnail
  status: "pending" | "migrating" | "success" | "already_subscribed" | "failed";
  error?: string;
  selected?: boolean; // For filtering and selectively migrating
}

export interface AppConfig {
  configured: boolean;
  clientId: string;
  appUrl: string;
}

export interface Playlist {
  id: string; // The playlist ID
  title: string; // Playlist title
  description: string; // Playlist description
  thumbnail: string; // Playlist thumbnail URL
  itemCount: number; // Number of items in playlist
  status: "pending" | "migrating" | "success" | "failed";
  error?: string;
  selected?: boolean;
}

export interface Video {
  id: string; // The video ID
  title: string;
  channelTitle: string;
  thumbnail: string;
  status: "pending" | "migrating" | "success" | "already_liked" | "failed";
  error?: string;
  selected?: boolean;
}
