/** 注册测试用的解析钩子（Node 20.6+）。用法：node --import ./test/register-loader.mjs test/run.mjs */
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register('./loader.mjs', pathToFileURL(import.meta.filename));
