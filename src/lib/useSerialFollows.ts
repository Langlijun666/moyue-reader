import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BookMeta } from "../types";
import { storeKey, type StoreEntry } from "./storeCatalog";
import {
  compareSerialRevision, installedSerialRevisions, readSerialPreference, resolveSerialSource, serialPreference,
  serialRevision, type SerialEntry,
} from "./serialSources";

const STORAGE_KEY = "moyue.serialFollows.v1";

export interface SerialFollow {
  entry: SerialEntry;
  available: boolean;
  needsBaseline: boolean;
  unversioned?: boolean;
  checkedAt?: number;
}

interface Subscription {
  entry: SerialEntry;
  checkedAt?: number;
  unversioned?: boolean;
  // Remains stable through checks, changes when the user unfollows and refollows.
  token: object;
}

type Subscriptions = Record<string, Subscription>;

function loadSubscriptions(): Subscriptions {
  const subscriptions: Subscriptions = {};
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (Array.isArray(rows)) for (const row of rows) {
      const entry = readSerialPreference(row);
      if (entry) {
        const checkedAt = typeof row.checkedAt === "number" && Number.isFinite(row.checkedAt) ? row.checkedAt : undefined;
        subscriptions[storeKey(entry)] = { entry, checkedAt, unversioned: row.unversioned === true, token: {} };
      }
    }
  } catch {
    // A damaged preference must not stop the shelf from opening.
  }
  return subscriptions;
}

export function useSerialFollows(books: BookMeta[], enabled: boolean) {
  const [subscriptions, setSubscriptions] = useState<Subscriptions>(() => enabled ? loadSubscriptions() : {});
  const [checking, setChecking] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const installed = useMemo(() => enabled ? installedSerialRevisions(books) : new Map<string, string | undefined>(), [books, enabled]);
  const current = useRef(subscriptions);
  const shelf = useRef(installed);
  shelf.current = installed;
  const mounted = useRef(true);
  const requests = useRef(new Map<string, { token: object; promise: Promise<SerialEntry> }>());
  const checked = useRef(new WeakSet<object>());
  const autoChecking = useRef(false);
  const downloadTokens = useRef(new WeakMap<SerialEntry, object>());
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const save = useCallback((next: Subscriptions) => {
    const rows = Object.values(next).map(({ entry, checkedAt, unversioned }) => ({ ...serialPreference(entry), checkedAt, unversioned }));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
    } catch {
      throw new Error("未能保存追更设置，请稍后重试");
    }
    current.current = next;
    setSubscriptions(next);
  }, []);

  const clearError = useCallback((key: string) => {
    setErrors((old) => {
      if (!(key in old)) return old;
      const next = { ...old };
      delete next[key];
      return next;
    });
  }, []);

  const resolveForUpdate = useCallback((key: string): Promise<SerialEntry> => {
    const subscription = current.current[key];
    if (!subscription || !shelf.current.has(key)) return Promise.reject(new Error("这本书已移出书架或取消追更"));
    const { token } = subscription;
    const existing = requests.current.get(key);
    if (existing?.token === token) return existing.promise;
    const isCurrent = () => mounted.current && current.current[key]?.token === token && shelf.current.has(key);
    setChecking((old) => new Set(old).add(key));
    const promise = resolveSerialSource(subscription.entry).then((entry) => {
      if (!isCurrent()) throw new Error("此次追更检查已取消");
      // A missing marker is not evidence that an earlier available update disappeared.
      if (serialRevision(entry)) {
        const installedRevision = shelf.current.get(key);
        const previous = subscription.checkedAt && serialRevision(subscription.entry);
        if ((installedRevision && compareSerialRevision(entry, installedRevision) < 0) ||
            (previous && compareSerialRevision(entry, previous) < 0)) throw new Error("书源返回了较早的版本，请稍后重试");
        save({ ...current.current, [key]: { entry, checkedAt: Date.now(), token } });
        clearError(key);
      } else {
        save({ ...current.current, [key]: { ...current.current[key], checkedAt: Date.now(), unversioned: true } });
        clearError(key);
      }
      downloadTokens.current.set(entry, token);
      return entry;
    }).catch((error: unknown) => {
      if (isCurrent()) setErrors((old) => ({
        ...old, [key]: error instanceof Error ? error.message : typeof error === "string" ? error : "暂时无法检查书源",
      }));
      throw error;
    }).finally(() => {
      if (requests.current.get(key)?.token !== token) return;
      requests.current.delete(key);
      if (mounted.current) setChecking((old) => {
        const next = new Set(old);
        next.delete(key);
        return next;
      });
    });
    requests.current.set(key, { token, promise });
    return promise;
  }, [clearError, save]);

  const check = useCallback(async (key: string) => {
    await resolveForUpdate(key).catch(() => undefined);
  }, [resolveForUpdate]);

  useEffect(() => {
    if (!enabled || autoChecking.current) return;
    const checkShelf = async () => {
      autoChecking.current = true;
      try {
        while (mounted.current) {
          const next = Object.entries(current.current).find(([key, subscription]) =>
            shelf.current.has(key) && !checked.current.has(subscription.token));
          if (!next) break;
          checked.current.add(next[1].token);
          await check(next[0]);
        }
      } finally {
        autoChecking.current = false;
      }
    };
    void checkShelf();
  }, [enabled, installed, subscriptions, check]);

  const setFollowing = useCallback((entry: SerialEntry, following: boolean) => {
    const key = storeKey(entry);
    if (!enabled || !mounted.current || Boolean(current.current[key]) === following) return;
    const next = { ...current.current };
    if (!following) delete next[key];
    else {
      const seed = entry.source === "online" ? { ...entry, latest: undefined, chapterCount: undefined } :
        { ...entry, updated: undefined };
      next[key] = { entry: seed, token: {} };
    }
    try {
      save(next);
      clearError(key);
    } catch (error) {
      setErrors((old) => ({ ...old, [key]: String(error instanceof Error ? error.message : error) }));
    }
  }, [clearError, enabled, save]);

  const toggle = useCallback((entry: StoreEntry) => {
    const key = storeKey(entry);
    if (entry.source !== "gutenberg" && shelf.current.has(key)) setFollowing(entry, !current.current[key]);
  }, [setFollowing]);

  // Called by the owner of a successful library transaction. Its new book
  // links may not have reached the next React render yet.
  const followLinked = useCallback((entry: SerialEntry) => setFollowing(entry, true), [setFollowing]);

  const markApplied = useCallback((entry: StoreEntry) => {
    if (entry.source === "gutenberg" || !serialRevision(entry)) return;
    const key = storeKey(entry);
    const sub = current.current[key];
    if (sub && sub.token === downloadTokens.current.get(entry) && serialRevision(sub.entry) === serialRevision(entry)) {
      clearError(key);
    }
    // The committed storeLinks, not a separate preference write, establish the
    // installed revision. A newer observation made during download stays visible.
  }, [clearError]);

  const follows = useMemo(() => {
    const result: Record<string, SerialFollow> = {};
    for (const [key, { entry, checkedAt, unversioned }] of Object.entries(subscriptions)) {
      if (!installed.has(key)) continue;
      const baseline = installed.get(key);
      result[key] = {
        entry, checkedAt, unversioned,
        available: Boolean(checkedAt && baseline && compareSerialRevision(entry, baseline) > 0),
        needsBaseline: !baseline || Boolean(unversioned),
      };
    }
    return result;
  }, [installed, subscriptions]);

  return { follows, checking, errors, toggle, followLinked, check, resolveForUpdate, markApplied };
}
