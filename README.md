# k9web

k9web is a browser-based, keyboard-first Kubernetes resource explorer inspired by k9s. It connects to the Kubernetes context available to its server process and provides a terminal-like view of cluster resources.

## Features

- Browse contexts, namespaces, and Kubernetes resources in tables; drill into a selected resource with **Enter**.
- Use **:** for resource commands, **/** to filter the current view, and **?** for help.
- Inspect details and YAML, and use pod actions for describe, logs, shell, and status.
- On pods, **l** opens logs and **s** opens a shell; **d** describes and **y** views YAML.
- **Ctrl+D** deletes the selected resource when supported.

Available actions depend on the Kubernetes permissions granted to the server identity.

## Run locally

Install dependencies with `npm install`. For development, run the backend and frontend in separate terminals:

```sh
npm run dev:server
npm run dev:web
```

For the production-style local server, build the frontend and start the server:

```sh
npm run build && npm start
```

The server listens on port `8080` by default. Set `PORT` to change it. `KUBECONFIG` may point to a kubeconfig file; if omitted, the Kubernetes client uses its normal default kubeconfig lookup and automatically detects in-cluster credentials when running in Kubernetes.

## Docker

Build and run the image, mounting your kubeconfig read-only:

```sh
docker build -t k9web:latest .
docker run --rm -p 8080:8080 --user "$(id -u):$(id -g)" \
  -v "$HOME/.kube/config:/kube/config:ro" \
  -e KUBECONFIG=/kube/config \
  k9web:latest
```

The image includes a pinned, checksum-verified `kubectl` binary for the target architecture. The container defaults to a non-root user; the example maps your host UID so it can read a mode-restricted kubeconfig. Alternatively, make the mounted kubeconfig readable by the image UID (10001). For a kubeconfig with a local API endpoint, ensure the container can reach that endpoint; `--network host` may be useful on Linux.

## Deploy to Kubernetes

Build the image, make it available to your cluster nodes, and apply the included Namespace, RBAC, Deployment, and Service:

```sh
docker build -t k9web:latest .
kubectl apply -f deploy/k9web.yaml
```

For a local k3d cluster, import the locally built image first:

```sh
k3d image import k9web:latest -c <cluster-name>
kubectl apply -f deploy/k9web.yaml
```

The included ClusterRole grants broad cluster-wide read access and mutation permissions for common resources to support a k9s-like experience. Review and narrow it for your environment; to make the app read-only, retain only its first `get`, `list`, and `watch` rule and remove the additional write and subresource rules. The Service is ClusterIP on port 80.

## Reverse proxy

There is no authentication built into k9web. Put authentication and TLS in the reverse proxy. The proxy must forward WebSocket upgrades for `/ws/` and should disable response buffering and use a long read timeout for logs and exec streams.

See [`deploy/nginx-example.conf`](deploy/nginx-example.conf) for a root setup and a `/k9s/` sub-path example. The sub-path location uses a trailing slash on `proxy_pass` to strip the `/k9s/` prefix; the frontend emits relative asset URLs so it works below that path.
