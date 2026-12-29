import * as k8s from '@kubernetes/client-node';

const kc = new k8s.KubeConfig();
kc.loadFromDefault();
const k8sApi = kc.makeApiClient(k8s.CoreV1Api);

const NAMESPACE = 'default';

// @kubernetes/client-node v1 throws ApiException with the HTTP status on `code`
function isNotFound(err) {
    return err?.code === 404 || err?.response?.statusCode === 404;
}

function isAlreadyExists(err) {
    return err?.code === 409 || err?.response?.statusCode === 409;
}

async function readOrCreate(read, create) {
    try {
        return await read();
    } catch (err) {
        if (!isNotFound(err)) throw err;
    }
    try {
        return await create();
    } catch (err) {
        // Another request created it concurrently
        if (isAlreadyExists(err)) return read();
        throw err;
    }
}


export async function setupPod(projectId) {


    const podManifest = {
        metadata: {
            name: `workshop-pod-${projectId}`,
            labels: {
                projectId: projectId
            }
        },
        spec: {
            volumes: [
                {
                    name: 'sync-volume',
                    emptyDir: {}
                }
            ],
            initContainers: [
                {
                    name: `init-container-${projectId}`,
                    image: "sync:61b74ceb75d0927f847c7a724ccbace4a98e4ef806f2948554888e60996f3ee6",
                    imagePullPolicy: 'Always',
                    command: [ "npm", "run", "hydrate" ],
                    volumeMounts: [
                        {
                            name: 'sync-volume',
                            mountPath: '/sync'
                        }
                    ],
                    resources: {
                        limits: {
                            cpu: '100m',
                            memory: '128Mi'
                        },
                        requests: {
                            cpu: '100m',
                            memory: '128Mi'
                        }
                    },
                    envFrom: [
                        {
                            secretRef: {
                                name: 'sync-container-secret'
                            }
                        }
                    ],
                    env: [
                        {
                            name: 'PROJECT_ID',
                            value: projectId
                        }
                    ]
                }

            ],
            containers: [
                {
                    name: `workshop-container-${projectId}`,
                    image: "workshop:4ee723f89914b01673a156d2c7590f4e0e547a5946f2b39c0dcefe0883b6ec24",
                    imagePullPolicy: 'Always',
                    command: [ "node", "/app/server.js", ],
                    ports: [
                        {
                            name: 'preview',
                            containerPort: 3000,
                            protocol: 'TCP'
                        },
                        {
                            name: 'control',
                            containerPort: 8357,
                            protocol: 'TCP'
                        }
                    ],
                    // next dev only binds :3000 after npm install; keep the pod out of the Service until then
                    readinessProbe: {
                        tcpSocket: { port: 'preview' },
                        initialDelaySeconds: 5,
                        periodSeconds: 3,
                        failureThreshold: 3
                    },
                    volumeMounts: [
                        {
                            name: 'sync-volume',
                            mountPath: '/sync'
                        }
                    ],
                    env: [
                        {
                            name: 'PROJECT_ID',
                            value: projectId
                        },
                        {
                            name: "ALLOWED_ORIGINS",
                            value: process.env.ALLOWED_ORIGINS || ""
                        }
                    ],
                    resources: {
                        limits: {
                            cpu: '250m',
                            memory: '512Mi'
                        },
                        requests: {
                            cpu: '250m',
                            memory: '512Mi'
                        }
                    }
                },
                {
                    name: `sync-container-${projectId}`,
                    image: "sync:61b74ceb75d0927f847c7a724ccbace4a98e4ef806f2948554888e60996f3ee6",
                    imagePullPolicy: 'Always',
                    command: [ "node", "/app/src/uploader.js" ],
                    volumeMounts: [
                        {
                            name: 'sync-volume',
                            mountPath: '/sync'
                        }
                    ],
                    resources: {
                        limits: {
                            cpu: '100m',
                            memory: '128Mi'
                        },
                        requests: {
                            cpu: '100m',
                            memory: '128Mi'
                        }
                    },
                    envFrom: [
                        {
                            secretRef: {
                                name: 'sync-container-secret'
                            }
                        }
                    ],
                    env: [
                        {
                            name: 'PROJECT_ID',
                            value: projectId
                        }
                    ]
                }
            ]
        }
    }

    const serviceManifest = {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: {
            name: `workshop-service-${projectId}`
        },
        spec: {
            selector: {
                projectId: projectId
            },
            ports: [
                {
                    name: `workshop-server`,
                    protocol: 'TCP',
                    port: 80,
                    targetPort: 'preview'
                },
                {
                    name: `mini-server`,
                    protocol: 'TCP',
                    port: 8357,
                    targetPort: 'control'
                }
            ]
        }
    }

    const [ pod, service ] = await Promise.all([
        readOrCreate(
            () => k8sApi.readNamespacedPod({ name: podManifest.metadata.name, namespace: NAMESPACE }),
            () => k8sApi.createNamespacedPod({ body: podManifest, namespace: NAMESPACE })
        ),
        readOrCreate(
            () => k8sApi.readNamespacedService({ name: serviceManifest.metadata.name, namespace: NAMESPACE }),
            () => k8sApi.createNamespacedService({ body: serviceManifest, namespace: NAMESPACE })
        )
    ])

    return { pod, service }
}

export async function deletePod(projectId) {
    await Promise.all([
        k8sApi.deleteNamespacedPod({
            name: `workshop-pod-${projectId}`,
            namespace: 'default'
        }),
        k8sApi.deleteNamespacedService({
            name: `workshop-service-${projectId}`,
            namespace: 'default'
        })
    ])
    return { message: `Deleted pod and service for project ${projectId}` }
}