import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectDirectoryName,workspaceFolderName} from '../apps/server/src/artifacts/workspace.ts';

test('项目目录名使用用户选择的素材文件夹，不随机使用项目 UUID',()=>{
 assert.equal(projectDirectoryName({id:'p1',sourceFolder:'audio',title:'多Agent协作'}),'audio');
 assert.equal(projectDirectoryName({id:'p1',sourceFolder:'video-001',title:'标题'}),'video-001');
 assert.equal(projectDirectoryName({id:'p1',sourceFolder:'../evil/name',title:'标题'}),'_evil_name');
 assert.equal(projectDirectoryName({id:'abcdefgh',sourceFolder:'',title:'标题'}),'abcdefgh');
 assert.equal(workspaceFolderName({id:'p1',sourceFolder:'audio'}),'audio');
});

test('同一素材文件夹可创建多个项目，各自使用独立工作目录',()=>{
 assert.equal(projectDirectoryName({id:'p2',sourceFolder:'new-001',workspaceFolder:'new-001-2'}),'new-001-2');
 assert.equal(projectDirectoryName({id:'p3',sourceFolder:'audio',workspaceFolder:''}),'audio');
});
