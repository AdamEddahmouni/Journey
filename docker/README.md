# Docker image

`docker/Dockerfile` builds a Linux image with Node.js 22, FFmpeg, the Chromium runtime libraries
and one installed Playwright Chromium build. The entry point is the Journey CLI, so arguments after
the image name go straight to `journey`.

```sh
docker build -f docker/Dockerfile -t journey-demo .
docker run --rm -v "$PWD:/work" journey-demo --ci record /work/demo.journey.json --out /work/artifacts
```

The image keeps the CLI as the unprivileged `node` user and writes recorded runs into the mounted
`/work` directory. The target application must be reachable from inside the container: use
`http://host.docker.internal:<port>` on Docker Desktop, or the service name of a compose network.
A project that targets `http://127.0.0.1:...` will otherwise point at the container itself.

Mount only the project and output directories you want the container to read and write. Saved
session files stay outside the project and are never baked into the image.

Limits: the Docker daemon is not available in this workspace, so this image recipe is provided
with a build command and an unverified status. Build it and run a fixture demo once on a machine
with Docker before relying on it in CI. The plain CLI (`pnpm build` then `journey demo`) needs no
container and is the supported default.
