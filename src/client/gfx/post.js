// The picture after it is drawn: what a camera does to light. Bloom — what
// burns bright (engines, tracers, fireballs, the sun, the lit windows at
// dusk) spills soft light round itself; ambient occlusion — corners, gaps and
// the ground under a plane fall into their own shade; then the film's curve
// (ACES) and the screen's colours. Each costs: 'low' draws straight to the
// screen as before, 'med' adds the bloom (at half size), 'high' on a computer
// adds the occlusion as well.
import { HalfFloatType, PerspectiveCamera, Scene, Vector2, WebGLRenderTarget } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * The occlusion, seeing only what is solid: glass, glow, smoke, clouds and
 * the sky dome (anything see-through or not writing depth) would otherwise
 * cast shade like walls.
 */
class SolidAO extends GTAOPass {
  _overrideVisibility() {
    const cache = this._visibilityCache;
    this.scene.traverseVisible((o) => {
      const m = o.material;
      if (o.isPoints || o.isLine || o.isLine2 || o.isSprite || (m && !Array.isArray(m) && (m.transparent || m.depthWrite === false))) {
        o.visible = false;
        cache.push(o);
      }
    });
  }
}

export class Post {
  constructor(renderer, { mobile = false } = {}) {
    this.r = renderer;
    this.mobile = mobile;
    this.level = 'high';
    const size = renderer.getDrawingBufferSize(new Vector2());
    // drawn in high range (so a flame can be brighter than white) and, on a
    // computer, smoothed at the edges as the screen would have done
    const rt = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType, samples: mobile ? 0 : 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.pass = new RenderPass(null, null);
    // only what burns blooms — engines, tracers, fire, lamps (pushed well past
    // white): a sunlit wing under a strong light is bright, but not that bright
    this.bloom = new UnrealBloomPass(new Vector2(size.x / 2, size.y / 2), 0.32, 0.3, 2.4);
    this.ao = null;
    this.out = new OutputPass();
    this.composer.addPass(this.pass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.out);
  }

  /** 'low', 'med' or 'high' (the settings' graphics quality). */
  setQuality(level) {
    this.level = level;
    this.bloom.enabled = level !== 'low';
    const wantAO = level === 'high' && !this.mobile;
    if (wantAO && !this.ao) {
      const s = this.r.getDrawingBufferSize(new Vector2());
      // (a stand-in scene and camera: render() hands it the real ones each frame)
      this.ao = new SolidAO(new Scene(), new PerspectiveCamera(), s.x, s.y);
      this.ao.blendIntensity = 0.85;
      this.composer.insertPass(this.ao, 1);
    }
    if (this.ao) this.ao.enabled = wantAO;
  }

  setSize(w, h) {
    this.composer.setPixelRatio(this.r.getPixelRatio());
    this.composer.setSize(w, h);
    // (the bloom works at half the size: soft light needs no fine detail)
    const s = this.r.getDrawingBufferSize(new Vector2());
    this.bloom.resolution.set(s.x / 2, s.y / 2);
  }

  /**
   * Draw a scene through the chain. `aoRadius` is how far round a corner
   * the shade reaches, in metres: close work in the hangar, wider in the sky.
   */
  render(scene, camera, aoRadius = 2) {
    if (this.level === 'low') return void this.r.render(scene, camera);
    this.pass.scene = scene; this.pass.camera = camera;
    if (this.ao?.enabled) {
      this.ao.scene = scene; this.ao.camera = camera;
      if (this.ao.radius !== aoRadius) this.ao.radius = aoRadius, this.ao.updateGtaoMaterial({ radius: aoRadius, distanceExponent: 1.4, thickness: 1.2, scale: 1 });
    }
    this.composer.render();
  }
}
