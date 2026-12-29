
/**
 * Builds the Kubernetes ClusterIP service URL for a project and target port.
 */
export function resolveProjectTarget(projectId, namespace, port) {
    // Must match the Service name created by backend/src/services/kubernetes/pod.service.js
    const serviceName = `workshop-service-${projectId}`;
    const serviceDNS = `${serviceName}.${namespace}.svc.cluster.local`;

    return `http://${serviceDNS}:${port}`;
}

/**
 * Resolves the Kubernetes service target URL for a parsed domain route.
 */
export function resolveRouteTarget(route, config) {
    const portByDomain = {
        preview: config.projectServicePort,
        fs: config.fsServicePort
    };

    const port = portByDomain[route.domainType];

    if (!port) {
        throw new Error(`Unsupported domain type: ${route.domainType}`);
    }

    return resolveProjectTarget(
        route.projectId,
        config.k8sNamespace,
        port
    );
}
