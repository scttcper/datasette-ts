type RegistryLike = {
  getDatabase(name: string): unknown;
  getDatabaseHash(name: string): Promise<string | null>;
};

export type HashUrlConfig = {
  enabled: boolean;
  hashLength?: number;
  defaultCacheTtlSeconds?: number;
};

export type HashUrlContext = {
  useHashedUrls: boolean;
  hashLength: number;
  defaultCacheTtlSeconds: number;
  normalizedPathname: string;
  databaseName: string | null;
  databaseUrlName: string | null;
  isHashedPath: boolean;
  cacheControl: string | null;
};

export type HashUrlResolution = {
  context: HashUrlContext;
  redirectUrl: string | null;
  notFound: boolean;
};

const DEFAULT_HASH_LENGTH = 7;
const DEFAULT_HASHED_TTL_SECONDS = 60 * 60 * 24 * 365;

export async function resolveHashUrlContext(
  registry: RegistryLike,
  url: URL,
  config: HashUrlConfig,
): Promise<HashUrlResolution> {
  const hashLength = config.hashLength ?? DEFAULT_HASH_LENGTH;
  const defaultCacheTtlSeconds =
    config.defaultCacheTtlSeconds ?? DEFAULT_HASHED_TTL_SECONDS;
  const hashEnabled = config.enabled || parseBooleanParam(url.searchParams.get("_hash"));
  const trimmedPathname = trimTrailingSlash(url.pathname);
  if (shouldSkipHashing(trimmedPathname)) {
    return {
      context: {
        useHashedUrls: hashEnabled,
        hashLength,
        defaultCacheTtlSeconds,
        normalizedPathname: trimmedPathname,
        databaseName: null,
        databaseUrlName: null,
        isHashedPath: false,
        cacheControl: null,
      },
      redirectUrl: null,
      notFound: false,
    };
  }

  const { basePath, suffix } = splitExtension(trimmedPathname);
  const encodedSegments = basePath.split("/").filter(Boolean);
  const decodedSegments = encodedSegments.map((segment) => decodeURIComponent(segment));
  const requestedSegment = decodedSegments[0] ?? null;

  let databaseName = requestedSegment;
  let isHashedPath = false;
  let parsedHash: string | null = null;

  if (databaseName && !registry.getDatabase(databaseName)) {
    const parsed = parseHashedSegment(databaseName, hashLength);
    if (parsed && registry.getDatabase(parsed.databaseName)) {
      databaseName = parsed.databaseName;
      isHashedPath = true;
      parsedHash = parsed.hash;
    }
  }

  let expectedHashPrefix: string | null = null;
  if (databaseName) {
    const hash = await registry.getDatabaseHash(databaseName);
    expectedHashPrefix = hash ? hash.slice(0, hashLength) : null;
  }

  if (isHashedPath && expectedHashPrefix) {
    if (parsedHash?.toLowerCase() !== expectedHashPrefix.toLowerCase()) {
      return {
        context: {
          useHashedUrls: hashEnabled || isHashedPath,
          hashLength,
          defaultCacheTtlSeconds,
          normalizedPathname: trimmedPathname,
          databaseName,
          databaseUrlName: databaseName,
          isHashedPath,
          cacheControl: null,
        },
        redirectUrl: null,
        notFound: true,
      };
    }
  }

  const useHashedUrls = hashEnabled || isHashedPath;
  const databaseUrlName =
    databaseName && expectedHashPrefix && useHashedUrls
      ? `${databaseName}-${expectedHashPrefix}`
      : databaseName;

  const normalizedSegments = [...encodedSegments];
  if (databaseName && encodedSegments.length > 0) {
    const encodedName = encodeURIComponent(databaseName);
    normalizedSegments[0] = encodedName;
  }
  const normalizedPathname = buildPath(normalizedSegments, suffix);

  let redirectUrl: string | null = null;
  if (hashEnabled && databaseName && expectedHashPrefix && !isHashedPath) {
    const encodedHashed = encodeURIComponent(`${databaseName}-${expectedHashPrefix}`);
    const hashedSegments = [...encodedSegments];
    if (hashedSegments.length > 0) {
      hashedSegments[0] = encodedHashed;
    } else {
      hashedSegments.push(encodedHashed);
    }
    const redirectPath = buildPath(hashedSegments, suffix);
    const redirect = new URL(url.toString());
    redirect.pathname = redirectPath;
    redirect.searchParams.delete("_hash");
    redirectUrl = redirect.toString();
  }

  const cacheControl = isHashedPath && expectedHashPrefix
    ? `public, max-age=${defaultCacheTtlSeconds}, immutable`
    : null;

  return {
    context: {
      useHashedUrls,
      hashLength,
      defaultCacheTtlSeconds,
      normalizedPathname,
      databaseName,
      databaseUrlName,
      isHashedPath,
      cacheControl,
    },
    redirectUrl,
    notFound: false,
  };
}

export async function resolveDatabaseUrlName(
  registry: RegistryLike,
  databaseName: string,
  useHashedUrls: boolean,
  hashLength = DEFAULT_HASH_LENGTH,
): Promise<string> {
  if (!useHashedUrls) {
    return databaseName;
  }
  const hash = await registry.getDatabaseHash(databaseName);
  if (!hash) {
    return databaseName;
  }
  return `${databaseName}-${hash.slice(0, hashLength)}`;
}

function trimTrailingSlash(pathname: string): string {
  if (pathname === "/") {
    return pathname;
  }
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

function splitExtension(pathname: string): { basePath: string; suffix: string } {
  if (pathname === "/.json") {
    return { basePath: "/", suffix: ".json" };
  }
  if (pathname.endsWith(".json")) {
    return { basePath: pathname.slice(0, -5), suffix: ".json" };
  }
  if (pathname.endsWith(".csv")) {
    return { basePath: pathname.slice(0, -4), suffix: ".csv" };
  }
  return { basePath: pathname, suffix: "" };
}

function buildPath(segments: string[], suffix: string): string {
  if (segments.length === 0) {
    return suffix ? `/${suffix}` : "/";
  }
  return `/${segments.join("/")}${suffix}`;
}

function parseHashedSegment(
  segment: string,
  hashLength: number,
): { databaseName: string; hash: string } | null {
  const separatorIndex = segment.length - hashLength - 1;
  if (separatorIndex <= 0) {
    return null;
  }
  if (segment[separatorIndex] !== "-") {
    return null;
  }
  const hash = segment.slice(separatorIndex + 1);
  if (!/^[0-9a-f]+$/i.test(hash)) {
    return null;
  }
  return {
    databaseName: segment.slice(0, separatorIndex),
    hash,
  };
}

function parseBooleanParam(value: string | null): boolean {
  if (!value) {
    return false;
  }
  return ["1", "true", "on", "yes"].includes(value.toLowerCase());
}

function shouldSkipHashing(pathname: string): boolean {
  if (pathname === "/") {
    return false;
  }
  if (pathname === "/static" || pathname.startsWith("/static/")) {
    return true;
  }
  return pathname === "/-" || pathname.startsWith("/-/");
}
