#!/usr/bin/env bash
# End-to-end test of the preview pod in a local Kubernetes (Docker Desktop).
#
# Run from the repo root:   ./pods/test-k8s.sh          (keeps the pod running at the end)
#                           ./pods/test-k8s.sh --cleanup (deletes everything at the end)
#
# Needs: Docker Desktop with Kubernetes enabled, kubectl, node, git.
set -euo pipefail

CLEANUP=false
[[ "${1:-}" == "--cleanup" ]] && CLEANUP=true

step() { printf "\n\033[1m==> %s\033[0m\n" "$1"; }
pass() { printf "  \033[32m✔ %s\033[0m\n" "$1"; }
fail() { printf "  \033[31m✘ %s\033[0m\n" "$1"; exit 1; }

[[ -d pods && -d backend ]] || fail "run this from the repo root (the folder with backend/ and pods/)"

step "Checking tools"
command -v kubectl >/dev/null || fail "kubectl not found (install Docker Desktop and enable Kubernetes)"
command -v docker  >/dev/null || fail "docker not found"
kubectl cluster-info >/dev/null 2>&1 || fail "no Kubernetes cluster reachable (Docker Desktop → Settings → Kubernetes → Enable)"
pass "kubectl context: $(kubectl config current-context)"

step "Checking the template bundle"
# The template bundle (Next.js boilerplate) comes from the sync side (Adnan).
# Put it at pods/.dist/repo.bundle, or point BUNDLE at it.
BUNDLE="${BUNDLE:-pods/.dist/repo.bundle}"
[[ -f "$BUNDLE" ]] || fail "no template bundle at $BUNDLE (get it from the sync side, e.g. aws s3 cp s3://<bucket>/templates/nextjs/repo.bundle pods/.dist/repo.bundle)"
git bundle verify "$BUNDLE" >/dev/null 2>&1 || fail "$BUNDLE is not a valid git bundle"
pass "$BUNDLE"

step "Building the image"
docker build -q -t kodr-preview:dev ./pods >/dev/null
pass "kodr-preview:dev"

step "Making the image available to the cluster"
# Docker Desktop's newer "kind" Kubernetes runs each node as its own container with its own
# image store, so images built with `docker build` are not visible there. Copy the image into
# every node that is a Docker container. (In the older "kubeadm" mode nodes share Docker's
# images, so there is nothing to copy.)
LOADED=false
for NODE in $(kubectl get nodes -o jsonpath='{.items[*].metadata.name}'); do
  if docker inspect "$NODE" >/dev/null 2>&1; then
    docker save kodr-preview:dev | docker exec -i "$NODE" ctr -n k8s.io images import - >/dev/null \
      || fail "could not load the image into node $NODE"
    pass "loaded into node $NODE"
    LOADED=true
  fi
done
$LOADED || pass "nodes share Docker's images (nothing to copy)"

step "Creating ConfigMap (bundle) and Secret (token key)"
kubectl delete pod project-test --ignore-not-found --wait=true >/dev/null
kubectl delete configmap default-bundle --ignore-not-found >/dev/null
kubectl create configmap default-bundle --from-file=repo.bundle="$BUNDLE" >/dev/null
# The Secret is shared with the backend and the router (k8s/preview-auth-secret.example.yml).
# Reuse it if it already exists (don't break a router running in the same cluster);
# otherwise create it with a random key and remove it again on --cleanup.
CREATED_SECRET=false
if ! kubectl get secret preview-auth-secret >/dev/null 2>&1; then
  kubectl create secret generic preview-auth-secret \
    --from-literal=PREVIEW_TOKEN_SECRET="$(openssl rand -hex 32)" >/dev/null
  CREATED_SECRET=true
fi
SECRET=$(kubectl get secret preview-auth-secret -o jsonpath='{.data.PREVIEW_TOKEN_SECRET}' | base64 --decode)
[[ ${#SECRET} -ge 32 ]] || fail "secret/preview-auth-secret has no PREVIEW_TOKEN_SECRET of 32+ characters"
pass "configmap/default-bundle, secret/preview-auth-secret ($($CREATED_SECRET && echo created || echo reused))"

step "Starting the pod"
kubectl apply -f pods/pod.yml >/dev/null
echo "  waiting for the pod to be ready (npm ci inside the pod can take 1–2 minutes)..."
if ! kubectl wait --for=condition=Ready pod/project-test --timeout=300s >/dev/null; then
  kubectl get pod project-test
  kubectl describe pod project-test | sed -n '/^Events:/,$p' | tail -15
  kubectl logs project-test -c app --tail=30 || true
  fail "pod did not become ready"
fi
pass "pod/project-test is Ready"

step "Port-forwarding 3000, 8357 and 80 (as 8080)"
# Service port 80 is where the router sends preview traffic; 8080 locally (80 needs root)
kubectl port-forward svc/project-test 3000:3000 8357:8357 8080:80 >/tmp/kodr-pf.log 2>&1 &
PF_PID=$!
trap 'kill $PF_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 20); do curl -s localhost:8357/health >/dev/null 2>&1 && break; sleep 1; done
pass "localhost:3000 (preview), localhost:8357 (API), localhost:8080 (Service port 80)"

step "Testing"
( cd pods/server && [[ -d node_modules/jsonwebtoken ]] || npm install --silent )
TOKEN=$(cd pods/server && PREVIEW_TOKEN_SECRET="$SECRET" node scripts/make-token.js test 1h)
AUTH=(-H "Authorization: Bearer $TOKEN")
JSON=(-H "Content-Type: application/json")

curl -sf localhost:8357/health | grep -q '"phase":"ready"' && pass "/health ready" || fail "/health"
[[ $(curl -s -o /dev/null -w '%{http_code}' localhost:8080/) == 200 ]] && pass "Service port 80 → next dev" || fail "Service port 80"
kubectl exec project-test -c app -- test ! -e /var/run/secrets/kubernetes.io/serviceaccount/token \
  && pass "no service account token in the pod" || fail "service account token is mounted"
[[ $(curl -s -o /dev/null -w '%{http_code}' localhost:8357/api/fs/tree) == 401 ]] && pass "no token → 401" || fail "auth not enforced"
curl -sf "${AUTH[@]}" localhost:8357/api/fs/tree | grep -q 'app/page.js' && pass "GET /api/fs/tree with token" || fail "/api/fs/tree"
curl -sf "${AUTH[@]}" "${JSON[@]}" -X PUT localhost:8357/api/fs/files \
  -d '{"files":[{"path":"app/page.js","content":"export default function P(){return <h1>Hello from the pod</h1>}"}]}' >/dev/null \
  && pass "PUT /api/fs/files" || fail "PUT /api/fs/files"
sleep 3
curl -s localhost:3000/ | grep -q "Hello from the pod" && pass "preview shows the change" || fail "preview did not update"
curl -sf "${AUTH[@]}" "${JSON[@]}" -X POST localhost:8357/api/git/commit -d '{"message":"Hello from the pod"}' | grep -q '"committed":true' \
  && pass "POST /api/git/commit" || fail "commit"
kubectl exec project-test -c app -- git clone -q /sync/repo.bundle /tmp/check >/dev/null 2>&1 \
  && kubectl exec project-test -c app -- git -C /tmp/check log --oneline -1 | grep -q "Hello from the pod" \
  && pass "bundle in the sync volume has the new commit" || fail "bundle not updated"
curl -sf "${AUTH[@]}" localhost:8357/api/git/history | grep -q "Hello from the pod" && pass "GET /api/git/history" || fail "history"

step "Done"
if $CLEANUP; then
  kubectl delete -f pods/pod.yml --wait=false >/dev/null
  kubectl delete configmap/default-bundle >/dev/null
  $CREATED_SECRET && kubectl delete secret/preview-auth-secret >/dev/null
  pass "cleaned up"
else
  echo "  The pod is still running. Preview: open http://localhost:3000 after:"
  echo "    kubectl port-forward svc/project-test 3000:3000 8357:8357"
  echo "  Remove it with:  kubectl delete -f pods/pod.yml && kubectl delete configmap/default-bundle secret/preview-auth-secret"
fi
