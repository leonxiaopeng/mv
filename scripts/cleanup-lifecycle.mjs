#!/usr/bin/env node
// Lifecycle policy: remove reproducible per-project scratch dirs and keep the
// newest shared renderer bundles. Defaults to dry-run; --apply is explicit.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyLifecycle, planLifecycle, defaultLifecyclePolicy} from '../apps/server/src/workflow/lifecycle.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = process.env.STUDIO_CACHE_DIR || path.join(root, 'cache', 'remotion-bundles');
const policy = {...defaultLifecyclePolicy, keepBundles: Number(process.env.STUDIO_KEEP_BUNDLES || defaultLifecyclePolicy.keepBundles)};
const plan = process.argv.includes('--apply') ? await applyLifecycle(root, cacheDir, policy) : await planLifecycle(root, cacheDir, policy);
const bytes = items => items.reduce((sum, item) => sum + (item.bytes || 0), 0);
console.log(JSON.stringify({mode: process.argv.includes('--apply') ? 'apply' : 'dry-run', policy, projects: plan.projects.map(item => ({name:item.name,temp:item.temp,bytes:bytes(item.temp)})), bundles: plan.bundles.map(item => ({name:item.name,bytes:item.bytes}))}, null, 2));
