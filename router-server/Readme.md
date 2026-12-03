# Router Server – Project Documentation

## 1. What Were We Building?

We built a **Router Server** for our Lovable-like website builder that routes incoming project traffic dynamically to the right Kubernetes Project Service without running a separate router per project.

It supports **two wildcard domain patterns** through the same Router Server:

- **Preview domain (`*.preview.example.com`)**: Forwards requests to the project's Next.js application (Service port `80` → container port `3000`).
- **File System domain (`*.fs.example.com`)**: Forwards requests to the project's Mini HTTP Server (Service port `8357` → container port `8357`).

Example URLs:

- `a07f1f77bcf86cd799439011.preview.example.com`
- `a07f1f77bcf86cd799439011.fs.example.com`
- `b08f1f77bcf86cd799439012.preview.example.com`

## 2. Expected Architecture

```text
                    Browser
                       |
              Kubernetes Ingress
           (*.preview / *.fs hosts)
                       |
                 Router Service
                       |
                 Router Server
                       |
             Identify Domain Type
                       |
            +----------+----------+
            |                     |
      Preview Domain          FS Domain
            |                     |
     Extract Project ID    Extract Project ID
            |                     |
     Project Service        Project Service
      (Port 80 -> 3000)     (Port 8357 -> 8357)
            |                     |
       Next.js App         Mini HTTP Server
```

## 3. Router Server Responsibilities

1. Receive incoming HTTP and WebSocket upgrade requests.
2. Parse and normalize the hostname from the `Host` header.
3. Identify the domain type (`preview` vs `fs`) from configured base domains.
4. Extract and validate the 24-character hex project ID (rejecting multi-label subdomains, invalid IDs, and unsupported domains with `400 Bad Request`).
5. Select the target Kubernetes Service port (`PROJECT_SERVICE_PORT` for preview, `FS_SERVICE_PORT` for file system).
6. Resolve the corresponding Kubernetes Service DNS (`<projectId>-service.<namespace>.svc.cluster.local`).
7. Reverse proxy the request (preserving method, path, query string, headers, body, and WebSocket upgrades) to the Project Service.
8. Handle missing Services or upstream failures gracefully (`502 Bad Gateway` without crashing).
9. Expose `/healthz` for Kubernetes readiness and liveness probes.

**Important:** The Router does not create or delete projects. Dynamic project Pod/Service provisioning belongs to `backend`.

## 4. Implementation Completed

### A. Router Server Application

Built with Node.js (ES modules):

- **[src/config/env.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/src/config/env.js)**: Loads `.env` (quietly in containers) and validates `NODE_ENV`, `PORT`, `PREVIEW_BASE_DOMAIN`, `FS_BASE_DOMAIN`, `K8S_NAMESPACE`, `PROJECT_SERVICE_PORT`, and `FS_SERVICE_PORT`.
- **[src/utils/hostname.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/src/utils/hostname.js)**: Domain-type detection (`parseProjectHost`), backward-compatible `extractProjectId`, and 24-hex project ID validation.
- **[src/services/project-resolver.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/src/services/project-resolver.js)**: Kubernetes Service DNS resolution (`resolveProjectTarget`, `resolveRouteTarget`).
- **[src/proxy/reverse-proxy.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/src/proxy/reverse-proxy.js)**: `http-proxy` configuration (`changeOrigin`, `xfwd`, `ws`, timeouts) with socket-safe `502` error handling for both HTTP responses and WebSocket upgrade sockets.
- **[src/server.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/src/server.js)**: `createRouterServer` factory, `/healthz` endpoint, structured request/WebSocket upgrade logging, HTTP routing, and WebSocket upgrade routing.
- **[test/project-resolver.test.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/test/project-resolver.test.js)** & **[test/router-server.test.js](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/test/router-server.test.js)**: Unit and integration test suite (`19` tests via `node --test`).

### B. Docker Configuration

- **[Dockerfile](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/router-server/Dockerfile)**:
  - `node:22-alpine` base image.
  - Production dependency installation (`npm ci --omit=dev`).
  - `src/` copied into `/app`.
  - Exposes port `8080`.

### C. Kubernetes Configuration

Configured manifests in `k8s/`:

- **[k8s/router-deployment.yml](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/k8s/router-deployment.yml)**:
  - 2 Router Server replicas.
  - Container port: `8080`.
  - CPU and memory requests/limits (`100m`/`128Mi` → `500m`/`512Mi`).
  - Readiness and liveness probes on `/healthz:8080`.
  - Environment variables: `PORT`, `PREVIEW_BASE_DOMAIN`, `FS_BASE_DOMAIN`, `K8S_NAMESPACE`, `PROJECT_SERVICE_PORT` (`80`), and `FS_SERVICE_PORT` (`8357`).
- **[k8s/router-service.yml](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/k8s/router-service.yml)**:
  - `ClusterIP` Service exposing port `80` → `targetPort: 8080`.
- **[k8s/ingress.yml](file:///c:/Users/Sujal%20Jaiswal/OneDrive/Desktop/lovable/kodr-loveable/k8s/ingress.yml)**:
  - NGINX Ingress (`ingressClassName: nginx`) routing `app.example.com` → `main-server-service:80`, and both `*.preview.example.com` and `*.fs.example.com` → `router-service:80`.

### D. Kubernetes Service Resolution

Dynamic Service targets constructed per request:

- **Preview (`*.preview.example.com`)**:
  ```text
  http://<projectId>-service.<namespace>.svc.cluster.local:80
  ```
  *(Project Service maps `80 → 3000` for Next.js.)*
- **File System (`*.fs.example.com`)**:
  ```text
  http://<projectId>-service.<namespace>.svc.cluster.local:8357
  ```
  *(Project Service maps `8357 → 8357` for the Mini HTTP Server.)*

## 5. Testing Completed

| Test | Expected Result | Status |
|---|---|---|
| Automated unit & integration suite (`npm test`) | 19/19 tests pass (mock Next.js & Mini HTTP servers) | Passed |
| Router health endpoint (`/healthz`) | HTTP 200 `OK` | Passed |
| Preview domain HTTP routing | Routes to port `80 → 3000`, preserves path/query/headers | Passed |
| File system domain HTTP routing | Routes to port `8357 → 8357`, preserves path/query/method/body | Passed |
| WebSocket proxying (`preview` & `fs`) | HTTP `101 Switching Protocols` + bidirectional frames | Passed |
| Multiple projects routing independently | Separate project Services receive isolated HTTP & WS traffic | Passed |
| Invalid project ID | HTTP `400 Bad Request` | Passed |
| Unsupported domain | HTTP `400` (Router direct) / `404` (Ingress unmatched host) | Passed |
| Missing project Service (HTTP & WS) | HTTP `502 Bad Gateway` without crashing | Passed |
| Ingress wildcard integration (`localhost:80`) | Both `*.preview.example.com` and `*.fs.example.com` route via `ingress-nginx` | Passed |
| Load balancing across 2 Router replicas | 20 requests split across both pods (11 + 9) | Passed |

## 6. Commands – How to Run, Build, and Test

Run these commands from the `kodr-loveable` root directory using PowerShell.

### A. Run Automated Router Server Tests

```powershell
npm --prefix ./router-server test
```

Runs `node --test test/*.test.js` covering hostname parsing, Service DNS/port resolution, HTTP preview/FS routing, WebSocket upgrades, multi-project isolation, and `400`/`502` error handling.

### B. Check Kubernetes Connection

```powershell
kubectl config current-context
kubectl cluster-info
kubectl get nodes
```

### C. Build Router Docker Image

```powershell
docker build -t router-server:latest ./router-server
```

### D. Install NGINX Ingress Controller (if not installed)

```powershell
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.12.0/deploy/static/provider/cloud/deploy.yaml
kubectl wait --namespace ingress-nginx --for=condition=ready pod --selector=app.kubernetes.io/component=controller --timeout=120s
```

### E. Create Preview Auth Secret, Deploy Router Server, and Apply Ingress

Generate a random secret (at least 32 characters) and store it in Kubernetes without committing it to Git:

```powershell
$secret = node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
kubectl create secret generic preview-auth-secret --from-literal=PREVIEW_TOKEN_SECRET="$secret"
```

Then deploy the Router Server and Ingress:

```powershell
kubectl apply -f k8s/router-deployment.yml
kubectl apply -f k8s/router-service.yml
kubectl apply -f k8s/ingress.yml
```

### F. Check Pods, Service, Endpoints, and Ingress

```powershell
kubectl get pods -l app=router-server -o wide
kubectl get endpoints router-service
kubectl get ingress
```

Expected: Two `Running` Router Pods (`10.1.0.x:8080`) listed in `router-service` endpoints and `loveable-ingress` bound to `localhost` on port `80`.

### G. Deploy Multi-Port Test Project (`3000` + `8357`)

```powershell
docker build -t router-test-project:latest ./router-test-project
kubectl apply -f ./router-test-project/deployment.yml
```

This deploys `a07f1f77bcf86cd799439011-service` exposing `80 → 3000` (Preview HTTP & WS) and `8357 → 8357` (File System HTTP & WS).

### H. Test Routing Through Ingress (`localhost:80`)

Preview domain:

```powershell
curl.exe -H "Host: a07f1f77bcf86cd799439011.preview.example.com" http://localhost
```

Expected: `Hello from Preview Server - Port 3000`

File System domain:

```powershell
curl.exe -H "Host: a07f1f77bcf86cd799439011.fs.example.com" http://localhost
```

Expected: `Hello from File System Server - Port 8357`

Invalid project ID:

```powershell
curl.exe -i -H "Host: invalid-id.fs.example.com" http://localhost
```

Expected: `400 Bad Request`

Missing project Service:

```powershell
curl.exe -i -H "Host: c09f1f77bcf86cd799439013.fs.example.com" http://localhost
```

Expected: `502 Bad Gateway`

*(To bypass Ingress and test `router-service` directly, run `kubectl port-forward service/router-service 8080:80` and target `http://localhost:8080` instead, including `curl.exe -i http://localhost:8080/healthz`.)*

### I. Check Router Logs & Restart Rollout

```powershell
kubectl logs deployment/router-server-deployment --tail=50
kubectl rollout restart deployment/router-server-deployment
kubectl rollout status deployment/router-server-deployment
```

### J. Clean Up Test Resources

```powershell
kubectl delete -f ./router-test-project/deployment.yml
```

## 7. Current Implementation Status

<badge color="success">HTTP, WebSocket, Ingress, and multi-replica routing verified</badge>

### Completed

- [x] Router Server application (`env.js`, `hostname.js`, `project-resolver.js`, `reverse-proxy.js`, `server.js`).
- [x] Preview domain (`*.preview.example.com` → Service port `80`) and File System domain (`*.fs.example.com` → Service port `8357`) routing.
- [x] Hostname parsing, domain-type detection, and 24-hex project ID validation.
- [x] Kubernetes Service DNS resolution (`<projectId>-service.<namespace>.svc.cluster.local`).
- [x] HTTP and WebSocket (`upgrade`) reverse proxying with socket-safe `502` error handling.
- [x] Health endpoint (`/healthz`).
- [x] Docker image (`router-server:latest`).
- [x] Kubernetes Deployment (2 replicas), Service, and Ingress (`loveable-ingress`).
- [x] Automated unit and integration test suite (`npm test`, 19/19 passing).
- [x] Live Kubernetes verification: multi-project routing, WebSocket proxying, NGINX Ingress integration, and load balancing across both replicas.

### Remaining

- [ ] Implement dynamic Project Pod and multi-port Service (`80 → 3000`, `8357 → 8357`) provisioning in `backend/src/services` (currently placeholder `.gitkeep`).
- [ ] Configure TLS/HTTPS certificates and real wildcard DNS for production domains.
- [ ] Perform production load/stress testing and tune logging/timeout policies as needed.

## 8. Current Overall Progress

Router Server implementation and Kubernetes Ingress verification are **complete (~95% complete for the routing layer)**. The remaining dependency before full end-to-end user flows is dynamic Project Pod/Service provisioning in `backend`.

## 9. Final Goal

When a user creates a project, the backend provisions its Project Pod (running Next.js on `3000` and the Mini HTTP Server on `8357`) and a multi-port Kubernetes Service (`80 → 3000`, `8357 → 8357`).

When traffic arrives at either `*.preview.example.com` or `*.fs.example.com`:

1. Kubernetes Ingress forwards the request to `router-service`.
2. A load-balanced `router-server` replica identifies the domain type and extracts the project ID.
3. Router Server resolves `<projectId>-service.<namespace>.svc.cluster.local` on port `80` (preview) or `8357` (file system).
4. Both HTTP requests and WebSocket connections are proxied transparently to the right container inside the Project Pod.
