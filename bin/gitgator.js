#!/usr/bin/env node
// npm 装的 gitgator 命令：Node 不对 node_modules 里的 .ts 做类型剥离，所以加载编译好的 dist。
// 已装版本（/usr/local/libexec/gitgator）照旧跑 TS 源码，不经这里。
import '../dist/entry/cli/main.js';
