/**
 * Journey core engine.
 *
 * One shared engine, two interfaces (CLI and Studio Lite), one versioned
 * action protocol. See docs/architecture/overview.md.
 */

export const CORE_VERSION = '0.4.0'; // x-release-please-version

export * from './timeline.js';
export * from './timings.js';
export * from './explorer/index.js';
export * from './director/index.js';
export * from './actor/index.js';
export * from './actor/containment.js';
export * from './actor/target-adapter.js';
export * from './motion/index.js';
export * from './capture/index.js';
export * from './capture/clock.js';
export * from './capture/frames.js';
export * from './capture/layout.js';
export * from './capture/compositor.js';
export * from './replay/index.js';
export * from './replay/cache.js';
export * from './replay/fidelity.js';
export * from './batch/index.js';
export * from './captions/index.js';
export * from './media/verify.js';
export * from './localization/index.js';
export * from './regression/index.js';
export * from './player/index.js';
export * from './brand/index.js';
export * from './auth/index.js';
export * from './presentation/index.js';
export * from './doctor.js';
export * from './browser.js';
export * from './safety/index.js';
export * from './session.js';
export * from './storage-state.js';
export * from './validation/index.js';
export * from './desktop/policy.js';
export * from './desktop/surface.js';
export * from './desktop/platform.js';
export * from './desktop/perception/ax.js';
export * from './desktop/perception/windows-uia.js';
export * from './desktop/fake.js';
export * from './desktop/loop.js';
export * from './desktop/grounding.js';
export * from './desktop/vision.js';
export * from './desktop/recording.js';
export * from './desktop/timeline-map.js';
export * from './agent/projection.js';
export * from './agent/run-project.js';
export * from './target/index.js';
export * from './desktop/windows.js';
export * from './desktop/macos.js';
export * from './desktop/linux.js';
export * from './desktop/target-adapter.js';
export * from './terminal/index.js';
export * from './orchestration/index.js';
export * from './agent/gateway.js';
export * from './agent/context.js';
export * from './agent/computer-use.js';
export * from './agent/frame-stream.js';
export * from './agent/context.js';
export * from './agent/speculative.js';
export * from './agent/task.js';
export * from './agent/voice.js';
export * from './agent/voice-adapters.js';
export * from './agent/push-to-talk.js';
export * from './agent/share.js';
export * from './agent/session-manager.js';
export * from './agent/session-review.js';
export * from './agent/skill-pack.js';

/**
 * Multi-clip composition (ADR 0006) stays namespaced and experimental: it is
 * not part of the v1 project schema and may change without a major version.
 */
export * as experimentalCompose from './compose/index.js';
