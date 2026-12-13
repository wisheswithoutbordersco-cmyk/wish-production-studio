import { storageGet, storageList, type StorageObjectInfo } from "./storage";

const QUICK_CREATE_METADATA_PREFIX = "products/quick-create/";
const QUICK_CREATE_PAGES_PREFIX = "pages/quick-create/";
const STORAGE_PAGE_SIZE = 1000;
// A full 100th page fails rather than assuming the listing is complete.
const MAX_STORAGE_LIST_PAGES = 100;

export interface RecentQuickCreateImage {
  id: string;
  imageUrl: string;
  title: string;
  pageNumber: number;
}

interface QuickCreateMetadata {
  jobId: string;
  prompt?: string;
}

interface StoredPageImage {
  key: string;
  pageNumber: number;
  createdAt: string | null;
}

function objectKey(prefix: string, name: string): string {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");
  const normalizedName = name.replace(/^\/+/, "");
  if (
    normalizedName === normalizedPrefix ||
    normalizedName.startsWith(`${normalizedPrefix}/`)
  ) {
    return normalizedName;
  }
  return `${normalizedPrefix}/${normalizedName}`;
}

function basename(name: string): string {
  const parts = name.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function timestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function listAllPages(prefix: string): Promise<StorageObjectInfo[]> {
  const files: StorageObjectInfo[] = [];
  const seenPages = new Set<string>();
  const seenObjects = new Set<string>();
  for (let pageIndex = 0; pageIndex < MAX_STORAGE_LIST_PAGES; pageIndex += 1) {
    const offset = pageIndex * STORAGE_PAGE_SIZE;
    const page = await storageList(prefix, {
      limit: STORAGE_PAGE_SIZE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (page.length === 0) break;

    const signature = JSON.stringify(
      page.map(file => [file.name, file.created_at, file.updated_at])
    );
    if (seenPages.has(signature)) {
      throw new Error(`Storage listing repeated a page for ${prefix}`);
    }
    seenPages.add(signature);
    let addedObjects = 0;
    for (const file of page) {
      if (seenObjects.has(file.name)) continue;
      seenObjects.add(file.name);
      files.push(file);
      addedObjects += 1;
    }
    if (page.length < STORAGE_PAGE_SIZE) break;
    if (addedObjects === 0) {
      throw new Error(`Storage listing made no object-name progress for ${prefix}`);
    }
    if (pageIndex === MAX_STORAGE_LIST_PAGES - 1) {
      throw new Error(
        `Storage listing exceeded the ${MAX_STORAGE_LIST_PAGES}-page safety limit for ${prefix}`
      );
    }
  }
  return files;
}

async function readQuickCreateMetadata(
  file: StorageObjectInfo
): Promise<QuickCreateMetadata | null> {
  const key = objectKey(QUICK_CREATE_METADATA_PREFIX, file.name);
  if (!key.startsWith(QUICK_CREATE_METADATA_PREFIX)) return null;

  try {
    const { url } = await storageGet(key);
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;

    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || !("jobId" in value)) {
      return null;
    }
    const metadata = value as Record<string, unknown>;
    if (
      typeof metadata.jobId !== "string" ||
      !/^[A-Za-z0-9_-]{6,64}$/.test(metadata.jobId)
    ) {
      return null;
    }

    return {
      jobId: metadata.jobId,
      ...(typeof metadata.prompt === "string"
        ? { prompt: metadata.prompt }
        : {}),
    };
  } catch {
    return null;
  }
}

function pageNumberFromName(name: string): number | null {
  const match = basename(name).match(/^page-(\d+)(?:_[a-f0-9]{8})?\.png$/i);
  if (!match) return null;
  const pageNumber = Number(match[1]);
  return Number.isSafeInteger(pageNumber) && pageNumber > 0 ? pageNumber : null;
}

function toStoredPageImage(
  prefix: string,
  file: StorageObjectInfo
): StoredPageImage | null {
  const key = objectKey(prefix, file.name);
  if (!key.startsWith(prefix)) return null;
  const pageNumber = pageNumberFromName(file.name);
  if (pageNumber === null) return null;
  return { key, pageNumber, createdAt: file.created_at };
}

export async function listRecentQuickCreateImages(
  requestedLimit = 10
): Promise<RecentQuickCreateImage[]> {
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(10, Math.floor(requestedLimit)))
    : 10;
  const metadataFiles = await listAllPages(QUICK_CREATE_METADATA_PREFIX);
  const candidates = metadataFiles
    .filter(file => /_meta(?:_[a-f0-9]{8})?\.json$/i.test(basename(file.name)))
    .sort(
      (left, right) =>
        timestamp(right.created_at) - timestamp(left.created_at) ||
        left.name.localeCompare(right.name)
    );

  const recentImages: RecentQuickCreateImage[] = [];
  for (const file of candidates) {
    const metadata = await readQuickCreateMetadata(file);
    if (!metadata) continue;

    const pagePrefix = `${QUICK_CREATE_PAGES_PREFIX}${metadata.jobId}/`;
    const pageFiles = await listAllPages(pagePrefix);
    const images = pageFiles
      .map(page => toStoredPageImage(pagePrefix, page))
      .filter((page): page is StoredPageImage => page !== null)
      .sort((left, right) => {
        const dateOrder =
          timestamp(right.createdAt) - timestamp(left.createdAt);
        return (
          dateOrder ||
          right.pageNumber - left.pageNumber ||
          left.key.localeCompare(right.key)
        );
      });
    const title = metadata.prompt?.trim().slice(0, 80) || "Quick Create";

    for (const image of images) {
      const { url } = await storageGet(image.key);
      recentImages.push({
        id: `${metadata.jobId}:${image.pageNumber}`,
        imageUrl: url,
        title,
        pageNumber: image.pageNumber,
      });
      if (recentImages.length >= limit) return recentImages;
    }
  }

  return recentImages;
}
