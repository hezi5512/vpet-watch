/**
 * BlueOS 项目静态自检：不编译 RPK，只检查容易遗漏的项目契约。
 * 用法：node ./scripts/verify-project.mjs
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const manifest = JSON.parse(
  fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8')
)

let passed = 0
let failed = 0

function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log('  ok  ' + name)
    return
  }
  failed++
  console.error('FAIL  ' + name + (detail ? ' - ' + detail : ''))
}

function walk(dir) {
  const result = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...walk(target))
    else result.push(target)
  }
  return result
}

const sourceFiles = walk(SRC).filter((file) => /\.(js|ux|json)$/.test(file))
const textFiles = sourceFiles.map((file) => ({
  file,
  text: fs.readFileSync(file, 'utf8'),
}))

check('应用名不超过 6 个字符', Array.from(manifest.name || '').length <= 6)
check('designWidth 为 390', manifest.config?.designWidth === 390)
check(
  '声明方屏与通用手表设备',
  manifest.deviceTypeList?.includes('watch') &&
    manifest.deviceTypeList?.includes('watch-square')
)

const iconPath = path.join(SRC, String(manifest.icon || '').replace(/^\//, ''))
check('应用图标存在', fs.existsSync(iconPath), iconPath)
check('Apache-2.0 许可证存在', fs.existsSync(path.join(ROOT, 'LICENSE')))

const pages = manifest.router?.pages || {}
check('入口页已注册', Boolean(pages[manifest.router?.entry]))
for (const route of Object.keys(pages)) {
  const pageFile = path.join(SRC, route, pages[route].component + '.ux')
  check('路由页面存在: ' + route, fs.existsSync(pageFile), pageFile)
}

const featureSet = new Set((manifest.features || []).map((item) => item.name))
const apiModules = new Set()
for (const item of textFiles) {
  const pattern = /from\s+['"](@blueos\.[^'"]+)['"]/g
  let match
  while ((match = pattern.exec(item.text))) apiModules.add(match[1].slice(1))
}
for (const feature of apiModules) {
  check('API feature 已声明: ' + feature, featureSet.has(feature))
}

for (const item of textFiles.filter((entry) => entry.file.endsWith('.ux'))) {
  if (path.basename(item.file) === 'app.ux') continue
  const relative = path.relative(ROOT, item.file)
  check(
    '页面包含 template/script/style: ' + relative,
    (item.text.match(/<template>/g) || []).length === 1 &&
      (item.text.match(/<script>/g) || []).length === 1 &&
      (item.text.match(/<style>/g) || []).length === 1
  )
  check(
    '页面包含圆屏适配: ' + relative,
    item.text.includes('@media screen and (device: watch-round)')
  )
  check('页面未残留 466px: ' + relative, !item.text.includes('466px'))
}

const pageSources = textFiles.filter(
  (entry) => entry.file.includes(path.join(SRC, 'pages')) && entry.file.endsWith('.ux')
)
check(
  '页面返回时使用跨 bundle 存档同步',
  pageSources.every((item) => !item.text.includes('game.ensureInit('))
)

const galleryPageSource = fs.readFileSync(
  path.join(SRC, 'pages', 'gallery', 'index.ux'),
  'utf8'
)
check(
  '图库使用普通 scroll 避免虚拟列表节点回收崩溃',
  galleryPageSource.includes('<scroll class="photo-list"') &&
    !galleryPageSource.includes('<list')
)
check(
  '图库列表不显示禁止商用提示',
  !galleryPageSource.includes('禁止商用') &&
    !galleryPageSource.includes('license-note')
)

const mainPageSource = fs.readFileSync(
  path.join(SRC, 'pages', 'index', 'index.ux'),
  'utf8'
)
const interactPageSource = fs.readFileSync(
  path.join(SRC, 'pages', 'interact', 'index.ux'),
  'utf8'
)
const aboutPageSource = fs.readFileSync(
  path.join(SRC, 'pages', 'about', 'index.ux'),
  'utf8'
)
const pomodoroPageSource = fs.readFileSync(
  path.join(SRC, 'pages', 'pomodoro', 'index.ux'),
  'utf8'
)
const imagesSource = fs.readFileSync(path.join(SRC, 'common', 'images.js'), 'utf8')
check(
  '主屏点击提示使用固定节点',
  mainPageSource.includes('<text class="float-tip">{{ floatTip }}</text>') &&
    !mainPageSource.includes('class="float-tip" if=')
)
check(
  '主屏顶栏下移避开实机上边框',
  /\.topbar\s*\{[^}]*margin-top:\s*12px/s.test(mainPageSource) &&
    /@media screen and \(device: watch-round\)[\s\S]*?\.topbar\s*\{[^}]*margin-top:\s*28px/s.test(
      mainPageSource
    )
)
check(
  '主屏与互动页启用低帧率动画',
  mainPageSource.includes('const ANIMATION_MS = 650') &&
    interactPageSource.includes('const ANIMATION_MS = 650') &&
    mainPageSource.includes('refreshPetImage()') &&
    interactPageSource.includes('refreshPetImage()')
)
check(
  '主屏关于入口与素材来源信息完整',
  mainPageSource.includes('value="关于" onclick="goAbout"') &&
    mainPageSource.includes("router.push({ uri: 'pages/about' })") &&
    aboutPageSource.includes('github.com/LorisYounger/VPet') &&
    aboutPageSource.includes('VPet-Simulator 的开源素材') &&
    !aboutPageSource.includes('我的信息') &&
    !aboutPageSource.includes('群号')
)
check(
  '番茄钟路由与常亮 API 已接入',
  Boolean(pages['pages/pomodoro']) &&
    pomodoroPageSource.includes(
      "import brightness from '@blueos.hardware.display.brightness'"
    ) &&
    featureSet.has('blueos.hardware.display.brightness')
)
check(
  '番茄钟使用真实时间戳倒计时',
  pomodoroPageSource.includes('this._endTs - Date.now()') &&
    pomodoroPageSource.includes('keepScreenOn: true') &&
    pomodoroPageSource.includes(
      'brightness.setKeepScreenOn({ keepScreenOn: false })'
    )
)
check(
  '番茄钟使用原版左右移动帧',
  pomodoroPageSource.includes(
    'images.getMove(this._direction, this._frame)'
  ) &&
    imagesSource.includes('walk_left_1.png') &&
    imagesSource.includes('walk_right_1.png')
)

const foodsSource = fs.readFileSync(path.join(SRC, 'common', 'foods.js'), 'utf8')
const foodIds = new Set(
  [...foodsSource.matchAll(/\bid:\s*'([^']+)'/g)].map((match) => match[1])
)
check('投喂清单包含24种原版物品', foodIds.size === 24)
check(
  '九个页面统一使用浅蓝商店主题',
  pageSources.length === 10 &&
    pageSources.every(
      (item) => item.text.includes('#eaf7fd') && item.text.includes('#08a1dc')
    )
)

for (const item of textFiles.filter((entry) => /\.(js|ux)$/.test(entry.file))) {
  const pattern = /(?:from\s+|import\s*)['"](\.{1,2}\/[^'"]+)['"]/g
  let match
  while ((match = pattern.exec(item.text))) {
    const imported = path.resolve(path.dirname(item.file), match[1])
    check(
      '相对导入存在: ' + path.relative(ROOT, imported),
      fs.existsSync(imported),
      path.relative(ROOT, item.file)
    )
  }
}

const imageNames = new Set(
  [...imagesSource.matchAll(/['"]([a-z0-9_]+\.png)['"]/g)].map(
    (match) => match[1]
  )
)
for (const image of imageNames) {
  check(
    '宠物图片存在: ' + image,
    fs.existsSync(path.join(SRC, 'assets', 'images', 'pet', image))
  )
}

const photosSource = fs.readFileSync(path.join(SRC, 'common', 'photos.js'), 'utf8')
const galleryImages = new Set(
  [...photosSource.matchAll(/gallery\/([a-z0-9_]+\.png)/g)].map(
    (match) => match[1]
  )
)
check('精选图库包含24张图片', galleryImages.size === 24)
for (const image of galleryImages) {
  check(
    '图库图片存在: ' + image,
    fs.existsSync(path.join(SRC, 'assets', 'images', 'gallery', image))
  )
}

const runtimeNodeImport = textFiles.some(
  (item) =>
    item.file.startsWith(SRC) &&
    /from\s+['"](?:fs|path|child_process|url)['"]|require\(['"](?:fs|path|child_process|url)['"]\)/.test(
      item.text
    )
)
check('运行时代码未引用 Node 内置模块', !runtimeNodeImport)
check(
  '源码没有 Unicode 替换字符',
  textFiles.every((item) => !item.text.includes('\uFFFD'))
)

console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
process.exitCode = failed ? 1 : 0
