const PROJECT_ID_RE = /^[a-f0-9]{24}$/i;

function parseHostname(hostHeader) {
    if (!hostHeader || typeof hostHeader !== "string") {
        throw new Error("Missing hostname");
    }

    try {
        return new URL(`http://${hostHeader}`).hostname.toLowerCase();
    } catch {
        throw new Error("Invalid hostname");
    }
}

function validateProjectId(projectId) {
    // Only one subdomain label is allowed.
    if (!PROJECT_ID_RE.test(projectId)) {
        throw new Error("Invalid project ID");
    }

    return projectId;
}

/**
 * Extracts and validates the project ID for a single base domain.
 */
export function extractProjectId(hostHeader, baseDomain) {
    const hostname = parseHostname(hostHeader);
    const suffix = `.${baseDomain.toLowerCase()}`;

    if (!hostname.endsWith(suffix)) {
        throw new Error("Invalid preview domain");
    }

    const projectId = hostname.slice(0, -suffix.length);
    return validateProjectId(projectId);
}

/**
 * Identifies the domain type and validates the project ID from a request host header.
 */
export function parseProjectHost(hostHeader, domainRoutes) {
    const hostname = parseHostname(hostHeader);

    const candidates = Object.entries(domainRoutes)
        .filter(([, baseDomain]) => Boolean(baseDomain))
        .map(([domainType, baseDomain]) => ({
            domainType,
            suffix: `.${baseDomain.toLowerCase()}`
        }))
        .sort((a, b) => b.suffix.length - a.suffix.length);

    const matched = candidates.find(({ suffix }) => hostname.endsWith(suffix));
    if (!matched) {
        throw new Error("Unsupported domain");
    }

    const projectId = hostname.slice(0, -matched.suffix.length);
    return {
        domainType: matched.domainType,
        projectId: validateProjectId(projectId)
    };
}
