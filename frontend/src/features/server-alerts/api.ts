import { apiRequest } from "@/lib/api";
import type { AlertEvent, AlertInput, AlertsResponse, BulkAction, BulkResult, Channel, ChannelConfig, ChannelsInfo, Delivery, ServerAlert, TelegramLinkCode } from "./types";

const BASE = "/api/alerts";

export const fetchAlerts = () => apiRequest<AlertsResponse>(BASE);

export const createAlert = async (input: AlertInput) =>
  (await apiRequest<{ alert: ServerAlert }>(BASE, { method: "POST", json: input })).alert;

export const updateAlert = async (id: string, input: AlertInput) =>
  (await apiRequest<{ alert: ServerAlert }>(`${BASE}/${id}`, { method: "PUT", json: input })).alert;

export const setAlertActive = async (id: string, active: boolean) =>
  (await apiRequest<{ alert: ServerAlert }>(`${BASE}/${id}`, { method: "PATCH", json: { active } })).alert;

/** Switches on/off and/or moves the expiry; switching on re-arms, a new expiry alone does not. */
export const patchAlert = async (id: string, patch: { active?: boolean; expiresAt?: number | null }) =>
  (await apiRequest<{ alert: ServerAlert }>(`${BASE}/${id}`, { method: "PATCH", json: patch })).alert;

export const bulkAlerts = (action: BulkAction, ids?: string[]) =>
  apiRequest<BulkResult>(`${BASE}/bulk`, { method: "POST", json: ids ? { action, ids } : { action } });

export const deleteAlert = (id: string) => apiRequest<void>(`${BASE}/${id}`, { method: "DELETE" });

export const fetchEvents = async (limit: number, before?: number) =>
  (await apiRequest<{ events: AlertEvent[] }>(`${BASE}/events?limit=${limit}${before ? `&before=${before}` : ""}`)).events;

export const fetchEventsSince = async (after: number) =>
  (await apiRequest<{ events: AlertEvent[] }>(`${BASE}/events/since?after=${after}`)).events;

export const clearEvents = () => apiRequest<void>(`${BASE}/events`, { method: "DELETE" });

export const fetchChannels = () => apiRequest<ChannelsInfo>(`${BASE}/channels`);

/** A Telegram chat is linked with createTelegramLinkCode; the only telegramChatId the server accepts here is null (unlink). */
export type ChannelsPatch = Partial<Pick<ChannelConfig, "webhookUrl" | "email" | "webhookFormat">> & { telegramChatId?: null; rotateWebhookSecret?: boolean };

export const saveChannels = (patch: ChannelsPatch) => apiRequest<ChannelsInfo>(`${BASE}/channels`, { method: "PUT", json: patch });

export const createTelegramLinkCode = () => apiRequest<TelegramLinkCode>(`${BASE}/telegram/link-code`, { method: "POST" });

export const testChannel = async (channel: Channel) =>
  (await apiRequest<{ delivery: Delivery }>(`${BASE}/channels/test`, { method: "POST", json: { channel } })).delivery;

export const savePushSubscription = (sub: PushSubscriptionJSON) =>
  apiRequest<void>(`${BASE}/push`, { method: "POST", json: sub });

export const removePushSubscription = (endpoint: string) =>
  apiRequest<void>(`${BASE}/push/unsubscribe`, { method: "POST", json: { endpoint } });
