import {mkdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {run} from '../agents/process.ts';

export interface VisualQaResult {
  ok: boolean;
  warnings: string[];
  frames: string[];
  blackFrameCount: number;
}

/**
 * Independent, renderer-agnostic visual smoke QA. It samples the delivered
 * video with ffmpeg and checks that each scene has a readable frame. This is
 * intentionally separate from the Remotion renderer so a renderer bug cannot
 * make its own QA pass.
 */
export async function runVisualQa(file: string, scenes: Array<{id: string; startFrame?: number; durationFrames: number}>, fps: number, outputDir: string): Promise<VisualQaResult> {
  await mkdir(outputDir, {recursive: true});
  const warnings: string[] = [];
  const frames: string[] = [];
  let blackFrameCount = 0;
  for (const scene of scenes) {
    const frame = path.join(outputDir, `${scene.id}.jpg`);
    const timestamp = Math.max(0, Number(scene.startFrame || 0) / fps + Math.min(0.25, scene.durationFrames / fps / 2));
    try {
      await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(timestamp), '-i', file, '-frames:v', '1', '-vf', 'blackdetect=d=0.05:pix_th=0.02', frame], {timeout: 30000});
      frames.push(frame);
      const probe = await run('ffmpeg', ['-v', 'error', '-i', frame, '-vf', 'blackdetect=d=0:pix_th=0.02', '-f', 'null', '-'], {timeout: 30000}).catch(() => '');
      if (/black_start/.test(probe)) { blackFrameCount++; warnings.push(`镜头 ${scene.id} 抽样帧接近全黑`); }
    } catch (error: any) {
      warnings.push(`镜头 ${scene.id} 无法生成视觉 QA 抽样帧：${error.message}`);
    }
  }
  return {ok: warnings.length === 0, warnings, frames, blackFrameCount};
}

export async function cleanupVisualQa(outputDir: string) {
  await rm(outputDir, {recursive: true, force: true});
}
