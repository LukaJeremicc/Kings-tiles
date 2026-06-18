// particles.js (Fish of Fortune version)
// ---------------------------------------------------------------------------
// Lightweight sparkle/splash particles for match feedback + win celebration.
// Sprites use a procedurally drawn glow texture and are updated each frame.
// ---------------------------------------------------------------------------

import * as THREE from "three";

// Soft radial glow texture, drawn once.
function glowTexture() {
  const S = 64;
  const cv = document.createElement("canvas");
  cv.width = cv.height = S;
  const g = cv.getContext("2d");
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.4, "rgba(255,255,255,0.7)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd; g.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(cv);
}

export class Particles {
  constructor(scene) {
    this.scene = scene;
    this.tex = glowTexture();
    this.items = [];
  }

  // Spray a small burst of sparkles outward from a world position.
  burst(pos, color = 0xffffff, count = 10, speed = 2.6) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex, color, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const s = new THREE.Sprite(mat);
      s.position.copy(pos);
      const sc = 0.25 + Math.random() * 0.3;
      s.scale.setScalar(sc);
      const a = Math.random() * Math.PI * 2;
      const sp = speed * (0.4 + Math.random() * 0.8);
      this.scene.add(s);
      this.items.push({
        sprite: s,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp + 1.2, // bias upward like a splash
        life: 0, max: 0.45 + Math.random() * 0.25,
        base: sc,
      });
    }
  }

  // Celebration: coins/sparkles raining from the top of the board.
  celebrate(color = 0xffd34e) {
    for (let i = 0; i < 60; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex, color, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const s = new THREE.Sprite(mat);
      s.position.set((Math.random() - 0.5) * 9, 6 + Math.random() * 3, 0.5);
      const sc = 0.3 + Math.random() * 0.4;
      s.scale.setScalar(sc);
      this.scene.add(s);
      this.items.push({
        sprite: s,
        vx: (Math.random() - 0.5) * 1.2,
        vy: -2 - Math.random() * 2,
        life: 0, max: 1.4 + Math.random() * 0.8,
        base: sc,
      });
    }
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.life += dt;
      const t = p.life / p.max;
      p.vy -= 5.5 * dt; // gravity
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += p.vy * dt;
      p.sprite.material.opacity = Math.max(0, 1 - t);
      p.sprite.scale.setScalar(p.base * (1 - t * 0.5));
      if (t >= 1) {
        this.scene.remove(p.sprite);
        p.sprite.material.dispose();
        this.items.splice(i, 1);
      }
    }
  }
}
