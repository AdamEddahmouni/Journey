# Run Journey in a container

[`docker/Dockerfile`](../../docker/Dockerfile) builds a Debian slim image with Node.js 22, FFmpeg,
the Chromium runtime libraries, one installed Playwright Chromium build and the built Journey CLI.
The entry point is `journey`, so arguments after the image name go to the CLI.

```sh
docker build -f docker/Dockerfile -t journey-demo .
docker run --rm -v "$PWD:/work" journey-demo --ci record /work/demo.journey.json --out /work/artifacts
```

## Network and files

The target application must be reachable from inside the container. On Docker Desktop use
`http://host.docker.internal:<port>`; in a compose network use the service name. A project that
targets `http://127.0.0.1:<port>` points at the container itself. Mount only the project and output
directories the container should read and write. Session files stay outside the project and must
not be baked into the image.

## Limits

The Docker daemon is not available in this workspace, so the image recipe is supplied with a
build command and **unverified** build/run status. Build it and record a fixture demo once on a
machine with Docker before use in CI. On a machine with Node.js, `pnpm build` then `journey demo`
needs no container and remains the default path. The container needs roughly the same disk space
as a local install plus the browser build.
