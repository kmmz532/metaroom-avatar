import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { findHiddenOutlines, registerMToonExporter } from '../src/avatar-material.js';

test('an outline hidden by the owner is not recreated for others', () => {
  const root = new THREE.Group();
  const add = (visible) => {
    const surface = { isMToonMaterial: true, outlineWidthMode: 'worldCoordinates', outlineWidthFactor: 0.01 };
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), [surface, { isOutline: true, visible }]));
    return surface;
  };
  const shown = add(true);
  const hidden = add(false);
  let plugin;
  const exporter = { register: (create) => (plugin = create({ extensionsUsed: {} })) };
  const sources = new Map([shown, hidden].map((source) => [source, source]));
  registerMToonExporter(exporter, sources, new Map(), findHiddenOutlines(root));
  const modes = [shown, hidden].map((source) => {
    const definition = {};
    plugin.writeMaterial(source, definition);
    return Object.values(definition.extensions)[0].outlineWidthMode;
  });
  assert.deepEqual(modes, ['worldCoordinates', 'none']);
});
