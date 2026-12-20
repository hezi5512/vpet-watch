/**
 * 开发期资产准备脚本（非运行时代码）
 *
 * 从 VPet 原版素材目录挑选静态帧，并从 .zlps 照片包提取精选图库图片。
 * 转换器按优先级尝试：ImageMagick (magick) → ffmpeg → Python PIL → 原样复制。
 *
 * 用法：node ./scripts/prepare-assets.js [VPet源码根目录]
 *   默认源码根目录为 ../VPet-main（与本项目同级）
 *
 * 注意：源文件名多含中文，全部按目录内排序索引选帧，不硬编码中文文件名。
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const SRC_ROOT = path.resolve(
  process.argv[2] || path.join(__dirname, '..', '..', 'VPet-main')
)
const VUP = path.join(
  SRC_ROOT,
  'VPet-Simulator.Windows',
  'mod',
  '0000_core',
  'pet',
  'vup'
)
const OUT_DIR = path.join(__dirname, '..', 'src', 'assets', 'images', 'pet')
const GALLERY_OUT_DIR = path.join(
  __dirname,
  '..',
  'src',
  'assets',
  'images',
  'gallery'
)
const PHOTO_ARCHIVES = path.join(
  SRC_ROOT,
  'VPet-Simulator.Windows',
  'mod',
  '0000_core',
  'file'
)
const LOGO_SRC = path.join(SRC_ROOT, 'vpeticon.png')
const LOGO_OUT = path.join(__dirname, '..', 'src', 'assets', 'images', 'logo.png')
const PET_TARGET_SIZE = 400
const GALLERY_TARGET_SIZE = 320

// { dir: vup 下的相对目录, index: 目录内 PNG 排序后的帧序号, out: 目标文件名 }
const FRAMES = [
  // 番茄钟自由移动（原版 MOVE 走路循环）
  { dir: 'MOVE/walk.left/A_Nomal', index: 0, out: 'walk_left_1.png' },
  { dir: 'MOVE/walk.left/A_Nomal', index: 1, out: 'walk_left_2.png' },
  { dir: 'MOVE/walk.left/A_Nomal', index: 2, out: 'walk_left_3.png' },
  { dir: 'MOVE/walk.right/A_Nomal', index: 0, out: 'walk_right_1.png' },
  { dir: 'MOVE/walk.right/A_Nomal', index: 1, out: 'walk_right_2.png' },
  { dir: 'MOVE/walk.right/A_Nomal', index: 2, out: 'walk_right_3.png' },
  // 待机（普通态沿用原版开心序列的开口笑脸，避免默认表情过于严肃）
  { dir: 'Default/Happy/1', index: 0, out: 'idle_happy.png' },
  { dir: 'Default/Happy/1', index: 1, out: 'idle_happy_2.png' },
  { dir: 'Default/Happy/1', index: 0, out: 'idle_nomal_1.png' },
  { dir: 'Default/Happy/1', index: 1, out: 'idle_nomal_2.png' },
  { dir: 'Default/PoorCondition/1', index: 0, out: 'idle_poor.png' },
  { dir: 'Default/PoorCondition/1', index: 3, out: 'idle_poor_2.png' },
  { dir: 'Default/Ill/1', index: 0, out: 'idle_ill.png' },
  { dir: 'Default/Ill/1', index: 3, out: 'idle_ill_2.png' },
  // 原版低概率待机动作（每种取两帧交替显示）
  { dir: 'State/StateONE/B_Happy/1', index: 0, out: 'special_sit_1.png' },
  { dir: 'State/StateONE/B_Happy/1', index: 2, out: 'special_sit_2.png' },
  { dir: 'IDEL/yawning/Nomal', index: 6, out: 'special_yawn_1.png' },
  { dir: 'IDEL/yawning/Nomal', index: 10, out: 'special_yawn_2.png' },
  { dir: 'IDEL/Bubbles/B', index: 6, out: 'special_bubbles_1.png' },
  { dir: 'IDEL/Bubbles/B', index: 14, out: 'special_bubbles_2.png' },
  { dir: 'IDEL/Meow/Happy/1', index: 5, out: 'special_meow_1.png' },
  { dir: 'IDEL/Meow/Happy/1', index: 8, out: 'special_meow_2.png' },
  // 摸头
  { dir: 'Touch_Head/Happy/B', index: 5, out: 'touch_happy.png' },
  { dir: 'Touch_Head/Happy/B', index: 6, out: 'touch_happy_2.png' },
  { dir: 'Touch_Head/B_Nomal', index: 5, out: 'touch_nomal.png' },
  { dir: 'Touch_Head/B_Nomal', index: 6, out: 'touch_nomal_2.png' },
  { dir: 'Touch_Body/B_Happy/tb1', index: 5, out: 'touch_body.png' },
  { dir: 'Touch_Body/B_Happy/tb1', index: 6, out: 'touch_body_2.png' },
  { dir: 'Raise/Raised_Static/B_Nomal', index: 2, out: 'raise.png' },
  { dir: 'Raise/Raised_Static/B_Nomal', index: 3, out: 'raise_2.png' },
  // 吃饭（back_lay 为身体层；front_lay 是原版夹食物的手部前景层，不需要）
  { dir: 'Eat/Nomal/back_lay', index: 8, out: 'eat_1.png' },
  { dir: 'Eat/Nomal/back_lay', index: 14, out: 'eat_2.png' },
  // 喝水
  { dir: 'Drink/Nomal/back_lay', index: 8, out: 'drink.png' },
  // 睡觉（B_Nomal 为睡眠循环段）
  { dir: 'Sleep/B_Nomal', index: 1, out: 'sleep_1.png' },
  { dir: 'Sleep/B_Nomal', index: 4, out: 'sleep_2.png' },
  // 打工（WorkONE 写字循环）
  { dir: 'WORK/WorkONE/B_1_Nomal', index: 1, out: 'work_1.png' },
  { dir: 'WORK/WorkONE/B_1_Nomal', index: 5, out: 'work_2.png' },
  // 学习（Study 读书循环）
  { dir: 'WORK/Study/B_1_Nomal', index: 1, out: 'study.png' },
  { dir: 'WORK/PlayONE/Nomal/B', index: 2, out: 'play.png' },
]

const GALLERY_FILES = [
  { zip: 'expression.zlps', entry: 'NO.1/01.png', out: 'expression_01.png' },
  { zip: 'expression.zlps', entry: 'NO.1/02.png', out: 'expression_02.png' },
  { zip: 'expression.zlps', entry: 'NO.1/05.png', out: 'expression_05.png' },
  { zip: 'expression.zlps', entry: 'NO.1/06.png', out: 'expression_06.png' },
  { zip: 'expression.zlps', entry: 'NO.1/08.png', out: 'expression_08.png' },
  { zip: 'expression.zlps', entry: 'NO.1/10.png', out: 'expression_10.png' },
  { zip: 'expression.zlps', entry: 'NO.1/03.png', out: 'expression_03.png' },
  { zip: 'expression.zlps', entry: 'NO.1/04.png', out: 'expression_04.png' },
  { zip: 'expression.zlps', entry: 'NO.1/09.png', out: 'expression_09.png' },
  { zip: 'expression.zlps', entry: 'NO.1/12.png', out: 'expression_12.png' },
  { zip: 'expression.zlps', entry: 'NO.1/15.png', out: 'expression_15.png' },
  { zip: 'expression.zlps', entry: 'NO.1/18.png', out: 'expression_18.png' },
  { zip: 'expression.zlps', entry: 'NO.1/22.png', out: 'expression_22.png' },
  { zip: 'expression.zlps', entry: 'NO.1/29.png', out: 'expression_29.png' },
  { zip: 'illustration.zlps', entry: '01.png', out: 'illustration_01.png' },
  { zip: 'illustration.zlps', entry: '02.png', out: 'illustration_02.png' },
  { zip: 'illustration.zlps', entry: '03.png', out: 'illustration_03.png' },
  { zip: 'illustration.zlps', entry: '04.png', out: 'illustration_04.png' },
  { zip: 'illustration.zlps', entry: '06.png', out: 'illustration_06.png' },
  { zip: 'illustration.zlps', entry: '08.png', out: 'illustration_08.png' },
  { zip: 'illustration.zlps', entry: '11.png', out: 'illustration_11.png' },
  { zip: 'illustration.zlps', entry: '15.png', out: 'illustration_15.png' },
  { zip: 'illustration.zlps', entry: '25.png', out: 'illustration_25.png' },
  { zip: 'illustration.zlps', entry: '30.png', out: 'illustration_30.png' },
]

// ---------- 转换器探测 ----------
function hasCmd(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { stdio: 'ignore', timeout: 15000 })
    return r.status === 0
  } catch (e) {
    return false
  }
}

let converter = null
if (hasCmd('magick', ['-version'])) converter = 'magick'
else if (hasCmd('ffmpeg', ['-version'])) converter = 'ffmpeg'
else if (
  hasCmd('python', ['-c', 'import PIL'])
) converter = 'pil'

function convert(src, dest, targetSize) {
  if (converter === 'magick') {
    const r = spawnSync(
      'magick',
      [src, '-resize', `${targetSize}x${targetSize}`, dest],
      { stdio: 'inherit' }
    )
    return r.status === 0
  }
  if (converter === 'ffmpeg') {
    const r = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        src,
        '-vf',
        `scale='min(${targetSize},iw)':-2`,
        dest,
      ],
      { stdio: 'ignore' }
    )
    return r.status === 0
  }
  if (converter === 'pil') {
    const py = [
      'import sys',
      'from PIL import Image',
      'im = Image.open(sys.argv[1])',
      `im.thumbnail((${targetSize}, ${targetSize}), Image.LANCZOS)`,
      'im.save(sys.argv[2], optimize=True)',
    ].join('; ')
    const r = spawnSync('python', ['-c', py, src, dest], { stdio: 'inherit' })
    return r.status === 0
  }
  return false
}

function extractZipEntry(zipPath, entryName, dest) {
  const py = [
    'import sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'open(sys.argv[3], "wb").write(z.read(sys.argv[2]))',
    'z.close()',
  ].join('; ')
  const r = spawnSync('python', ['-c', py, zipPath, entryName, dest], {
    stdio: 'inherit',
  })
  return r.status === 0
}

// ---------- 主流程 ----------
if (!fs.existsSync(VUP)) {
  console.error(`[错误] 找不到 VPet 素材目录: ${VUP}`)
  console.error('用法: node ./scripts/prepare-assets.js <VPet源码根目录>')
  process.exit(1)
}
fs.mkdirSync(OUT_DIR, { recursive: true })

console.log(`源素材目录: ${VUP}`)
console.log(`转换器: ${converter || '无（原样复制，建议安装 ImageMagick/ffmpeg/PIL 以缩放）'}`)

let total = 0
let failed = 0
for (const f of FRAMES) {
  const dir = path.join(VUP, f.dir)
  if (!fs.existsSync(dir)) {
    console.error(`[缺失] 目录不存在: ${f.dir}`)
    failed++
    continue
  }
  const pngs = fs
    .readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith('.png'))
    .sort()
  const name = pngs[Math.min(f.index, pngs.length - 1)]
  if (!name) {
    console.error(`[缺失] 目录内无 PNG: ${f.dir}`)
    failed++
    continue
  }
  const src = path.join(dir, name)
  const dest = path.join(OUT_DIR, f.out)
  let ok = false
  if (converter) ok = convert(src, dest, PET_TARGET_SIZE)
  if (!ok) {
    fs.copyFileSync(src, dest) // 兜底：原样复制
    if (converter) console.warn(`[警告] 转换失败，已原样复制: ${f.out}`)
  }
  const kb = Math.round(fs.statSync(dest).size / 1024)
  console.log(`  ${f.out}  <-  ${f.dir}/${name}  (${kb}KB)`)
  total += fs.statSync(dest).size
}

// 应用图标
if (fs.existsSync(LOGO_SRC)) {
  fs.mkdirSync(path.dirname(LOGO_OUT), { recursive: true })
  let ok = false
  if (converter) ok = convert(LOGO_SRC, LOGO_OUT, PET_TARGET_SIZE)
  if (!ok) fs.copyFileSync(LOGO_SRC, LOGO_OUT)
  console.log(`  logo.png  <-  vpeticon.png`)
} else {
  console.warn('[警告] 未找到 vpeticon.png，请手动放置 src/assets/images/logo.png')
}

// 精选照片图库（.zlps 实际为 ZIP）。照片包授权禁止商用，详见 README。
fs.mkdirSync(GALLERY_OUT_DIR, { recursive: true })
let galleryTotal = 0
let galleryFailed = 0
const tempDir = fs.mkdtempSync(path.join(__dirname, '.gallery-'))
for (const item of GALLERY_FILES) {
  const archive = path.join(PHOTO_ARCHIVES, item.zip)
  const extracted = path.join(tempDir, item.out)
  const dest = path.join(GALLERY_OUT_DIR, item.out)
  if (!fs.existsSync(archive) || !extractZipEntry(archive, item.entry, extracted)) {
    console.error(`[缺失] 无法提取图库图片: ${item.zip}/${item.entry}`)
    galleryFailed++
    continue
  }
  let ok = false
  if (converter) ok = convert(extracted, dest, GALLERY_TARGET_SIZE)
  if (!ok) fs.copyFileSync(extracted, dest)
  const size = fs.statSync(dest).size
  galleryTotal += size
  console.log(`  gallery/${item.out}  <-  ${item.zip}/${item.entry}`)
}
fs.rmSync(tempDir, { recursive: true, force: true })

console.log(
  `完成: ${FRAMES.length - failed}/${FRAMES.length} 帧, ` +
    `${GALLERY_FILES.length - galleryFailed}/${GALLERY_FILES.length} 张图库, ` +
    `宠物图 ${(total / 1024 / 1024).toFixed(2)}MB, ` +
    `图库 ${(galleryTotal / 1024 / 1024).toFixed(2)}MB` +
    (failed || galleryFailed ? `, ${failed + galleryFailed} 个失败` : '')
)
if (!converter) {
  console.warn(
    '[提示] 未缩放的 1000×1000 帧解码后每张约占 4MB 内存，正式打包前建议安装转换工具后重跑本脚本。'
  )
}
