// Kubernetes side: list preview pods and delete a project's pod + service.
// Names and labels match backend/src/services/kubernetes/pod.service.js:
//   pod     workshop-pod-<projectId>      label projectId=<projectId>
//   service workshop-service-<projectId>
// That file is not changed; this delete is our own because the reaper needs it to be
// idempotent (a pod that is already gone is a success, not an error).
import * as k8s from "@kubernetes/client-node";

const isNotFound = (err) => err?.code === 404 || err?.response?.statusCode === 404;

async function ignoreNotFound(promise) {
  try {
    await promise;
    return true;
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
}

export function createK8sClient({ namespace }) {
  const kc = new k8s.KubeConfig();
  kc.loadFromDefault(); // in-cluster service account, or ~/.kube/config locally
  const core = kc.makeApiClient(k8s.CoreV1Api);

  return {
    async listProjectPods() {
      const res = await core.listNamespacedPod({ namespace, labelSelector: "projectId" });
      return res.items
        .filter((pod) => pod.metadata?.name?.startsWith("workshop-pod-"))
        .map((pod) => ({
          name: pod.metadata.name,
          projectId: pod.metadata.labels.projectId,
          createdAt: new Date(pod.metadata.creationTimestamp).getTime(),
          deleting: Boolean(pod.metadata.deletionTimestamp),
        }));
    },

    async deleteProject(projectId) {
      const [pod, service] = await Promise.all([
        ignoreNotFound(core.deleteNamespacedPod({ name: `workshop-pod-${projectId}`, namespace })),
        ignoreNotFound(core.deleteNamespacedService({ name: `workshop-service-${projectId}`, namespace })),
      ]);
      return { pod, service };
    },
  };
}
