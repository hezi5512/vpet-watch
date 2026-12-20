/**
 * 开发期逻辑自检脚本（非运行时代码）
 * 将 game.js 的 BlueOS storage 依赖打桩后，在 Node 中验证核心逻辑：
 *   衰减、状态机、互动、喂食、活动、图库、离线结算、存档往返。
 * 用法：node ./scripts/test-logic.mjs
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const COMMON = path.join(__dirname, '..', 'src', 'common')

// 打桩 storage：内存 KV
const stub = `
const __kv = globalThis.__vpetTestKv || (globalThis.__vpetTestKv = {})
const storage = {
  get(o) { __kv[o.key] !== undefined ? o.success && o.success(__kv[o.key]) : o.fail && o.fail() },
  set(o) { __kv[o.key] = o.value; o.success && o.success() },
}
export const __stubKv = __kv
`
const src = fs.readFileSync(path.join(COMMON, 'game.js'), 'utf8')
const foodsSource = fs
  .readFileSync(path.join(COMMON, 'foods.js'), 'utf8')
  .replace('export default', 'const FOODS =')
const worksSource = fs
  .readFileSync(path.join(COMMON, 'works.js'), 'utf8')
  .replace('export default', 'const WORKS =')
const photosSource = fs
  .readFileSync(path.join(COMMON, 'photos.js'), 'utf8')
  .replace('export default', 'const PHOTOS =')
const patched = src
  .replace("import storage from '@blueos.storage.storage'", stub)
  .replace("import FOODS from './foods.js'", foodsSource)
  .replace("import WORKS from './works.js'", worksSource)
  .replace("import PHOTOS from './photos.js'", photosSource)
const tmp = path.join(COMMON, '.game.test.tmp.mjs')
fs.writeFileSync(tmp, patched)

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log(`  ok  ${name}`)
  } else {
    fail++
    console.error(`FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

try {
  const mod = await import('file://' + tmp)
  const game = mod.default

  // --- 初始化（无存档 → 默认值） ---
  await new Promise((res) => game.ensureInit(res))
  check('初始金钱=100', game.state.money === 100)
  check('初始等级=1', game.state.level === 1)
  check('初始心情=60', game.state.feeling === 60)
  check('初始状态 Nomal', game.state.mode === 'Nomal')
  check('上限 Lv1: strengthMax=104', game.strengthMax() === 104)
  check('升级需求 Lv1=100', game.levelUpNeed() === 100)
  check('初始图库含24张照片', game.getGallery().length === 24)
  check('初始解锁应援照片', game.getPhotoView('support').unlocked)
  check(
    '扩展图库照片已注册且默认锁定',
    game.getPhotoView('book').price === 180 &&
      !game.getPhotoView('book').unlocked &&
      !game.getPhotoView('fireworks').unlocked
  )

  // --- 在线 tick 衰减 ---
  const foodBefore = game.state.strengthFood
  game.state.lastTickTs = Date.now() - 60000 // 假装过了 1 分钟
  game.tick()
  check(
    '1分钟 tick 后饱食下降',
    game.state.strengthFood < foodBefore,
    `before=${foodBefore} after=${game.state.strengthFood}`
  )

  // --- 摸头 ---
  const feelBefore = game.state.feeling
  const strBefore = game.state.strength
  const r1 = game.pet()
  check('摸头成功', r1.ok)
  check('摸头 心情+1', Math.abs(game.state.feeling - feelBefore - 1) < 1e-9)
  check('摸头 体力-2', Math.abs(game.state.strength - (strBefore - 2)) < 1e-9)
  check('摸头计数+1', game.state.touchHeadCount === 1)

  // --- 摸身 / 抱起 ---
  const bodyBefore = game.state.touchBodyCount
  const r1b = game.touchBody()
  check('摸身成功', r1b.ok && game.state.touchBodyCount === bodyBefore + 1)
  const raiseBefore = game.state.raiseCount
  const r1c = game.raise()
  check('抱起成功且不改变养成状态', r1c.ok && game.state.raiseCount === raiseBefore + 1)

  // --- 满心情仍可互动并累计图库进度 ---
  game.state.strength = game.strengthMax()
  game.state.feeling = game.feelingMax()
  const fullMoodHeadBefore = game.state.touchHeadCount
  const fullMoodStrengthBefore = game.state.strength
  const fullMoodTouch = game.pet()
  check('满心情仍可摸头', fullMoodTouch.ok)
  check('满心情摸头仍累计次数', game.state.touchHeadCount === fullMoodHeadBefore + 1)
  check('满心情摸头仍消耗体力', game.state.strength === fullMoodStrengthBefore - 2)
  check(
    '满心情互动不溢出且如实返回增量',
    game.state.feeling === game.feelingMax() && fullMoodTouch.feelingGain === 0
  )

  // --- 图库金币解锁 / 收藏 ---
  const cryBefore = game.state.money
  const unlockCry = game.unlockPhoto('cry')
  check('金币提前解锁照片', unlockCry.ok && game.getPhotoView('cry').unlocked)
  check('解锁照片扣除金币', game.state.money === cryBefore - 80)
  const favoriteCry = game.togglePhotoFavorite('cry')
  check('收藏已解锁照片', favoriteCry.ok && game.getPhotoView('cry').favorite)
  game.state.money = 100

  // --- 喂食 ---
  const moneyBefore = game.state.money
  game.state.feedCount = 2
  const r2 = game.feed('kele') // 可乐 ¥9 口渴+50 心情+50
  check('喂可乐成功', r2.ok)
  check('扣钱 ¥9', Math.abs(game.state.money - (moneyBefore - 9)) < 1e-9)
  check('投喂计数触发图库自动解锁', game.getPhotoView('melon').unlocked)
  const r2b = game.feed('kele') // 冷却中，收益打折但仍可吃
  check('吃腻仍可吃（收益衰减）', r2b.ok)
  game.state.money = 3
  const r3 = game.feed('fanqieyimian') // ¥42 买不起
  check('金钱不足被拒', !r3.ok && r3.msg === '金钱不足')
  game.state.money = 100

  // --- 救急药只在低健康可用，普通保健药不受限制 ---
  game.state.health = 100
  const vitamin = game.feed('weishengsuc')
  check('健康时仍可使用普通保健药', vitamin.ok)
  const r4 = game.feed('taiyangxi')
  check('健康时不能吃太阳系救急药', !r4.ok)
  game.state.health = 30
  const r5 = game.feed('taiyangxi')
  check('低健康可吃免费药', r5.ok)
  check('吃药后健康回升', game.state.health > 30)
  game.state.health = 100
  game.state.mode = game.calMode()

  // --- 打工 ---
  const r6 = game.startWork('zhibo') // 需 Lv20
  check('等级不足被拒', !r6.ok)
  const r7 = game.startWork('wenan')
  check('开始文案打工', r7.ok && game.state.petState === 'work')
  const r8 = game.startWork('wenan')
  check('重复打工被拒', !r8.ok)
  // 模拟打工 10 分钟（在线 tick 上限 2 分钟/次，直接调 simStep）
  const moneyBeforeWork = game.state.money
  game.state.workStartTs = Date.now() - 10 * 60000
  game.simStep(10 * 0.2, 1, { offline: true, nowTs: Date.now() })
  check('打工累计收入>0', game.state.workAccum > 0 || game.state.money > moneyBeforeWork)
  const r9 = game.stopWork()
  check('结束打工结算', r9.ok && game.state.petState === 'idle')
  check('打工后金钱增加', game.state.money > moneyBeforeWork)
  check('提前结束有效工作计数+1', game.state.workCount === 1)

  // --- 玩耍：原版 Feeling=-1 表示进行中恢复心情，收益进经验 ---
  game.state.strength = game.strengthMax()
  game.state.strengthFood = game.strengthMax()
  game.state.strengthDrink = game.strengthMax()
  game.state.feeling = 50
  const moneyBeforePlay = game.state.money
  const feelingBeforePlay = game.state.feeling
  const playStart = game.startWork('youxi')
  check('开始玩游戏', playStart.ok)
  game.state.workStartTs = Date.now() - 30 * 60000
  game.simStep(30 * 0.2, 1, { offline: true, nowTs: Date.now() })
  check('玩耍完成后回到空闲', game.state.petState === 'idle')
  check('玩耍提升心情', game.state.feeling > feelingBeforePlay)
  check('玩耍不获得金钱', Math.abs(game.state.money - moneyBeforePlay) < 1e-9)
  check('玩耍完成计数+1', game.state.playCount === 1)

  // --- 睡眠 ---
  game.state.strength = 50
  const r10 = game.toggleSleep()
  check('入睡', r10.ok && game.state.petState === 'sleep')
  const strSleepBefore = game.state.strength
  game.simStep(5 * 0.2, 1, { offline: true, nowTs: Date.now() })
  check('睡眠回体力', game.state.strength > strSleepBefore)
  const r11 = game.pet()
  check('睡觉时不能摸头', !r11.ok)
  game.toggleSleep() // 唤醒

  // --- 升级 ---
  game.state.level = 1
  game.state.likabilityMax = 100
  game.state.exp = 100 // Lv1 需 100
  const likMaxBefore = game.state.likabilityMax
  game._levelUpLoop()
  check('升级到 Lv2', game.state.level === 2)
  check('好感上限+10', game.state.likabilityMax === likMaxBefore + 10)

  // --- 状态机 ---
  game.state.health = 20
  game.state.likability = 0
  game.state.feeling = 60
  check('低健康→生病', game.calMode() === 'Ill')
  game.state.health = 50
  check('中健康→状态不佳', game.calMode() === 'PoorCondition')
  game.state.health = 100
  game.state.feeling = game.feelingMax()
  check('高心情→开心', game.calMode() === 'Happy')
  game.state.feeling = 60
  game.state.mode = game.calMode()

  // --- 生病禁止打工 ---
  game.state.health = 10
  game.state.mode = game.calMode()
  const r12 = game.startWork('wenan')
  check('生病无法打工', !r12.ok)
  game.state.health = 100
  game.state.mode = game.calMode()

  // --- 下溢惩罚 ---
  game.state.strengthFood = -10
  const healthBefore = game.state.health
  game._clampWithPenalty()
  check('饥饿透支扣健康', game.state.health === healthBefore - 10)
  check('饱食钳到 0', game.state.strengthFood === 0)
  game.state.health = 100
  game.state.strengthFood = 100
  game.state.strengthDrink = 100

  // --- 离线结算：8 小时封顶 + 健康保底 ---
  game.state.petState = 'idle'
  game.state.lastSaveTs = Date.now() - 20 * 3600000 // 离开 20 小时
  game.state.health = 100
  game.applyOffline()
  check('离线封顶 480 分钟', game.offlineSummary.cappedMin === 480)
  check('离线后健康≥20', game.state.health >= 20, `health=${game.state.health}`)
  check(
    '离线有衰减',
    game.offlineSummary.foodDiff < 0 || game.offlineSummary.drinkDiff < 0
  )

  // --- 超过离线封顶时，仍应从离开时刻开始完整结算工作 ---
  game.state.health = 100
  game.state.strengthFood = game.strengthMax()
  game.state.strengthDrink = game.strengthMax()
  game.state.feeling = 60
  game.state.mode = game.calMode()
  const cappedWork = game.startWork('wenan')
  check('开始超长离线前的打工', cappedWork.ok)
  const cappedWorkMoney = game.state.money
  const cappedWorkStart = Date.now() - 20 * 3600000
  game.state.workStartTs = cappedWorkStart
  game.state.lastSaveTs = cappedWorkStart
  game.applyOffline()
  check('超长离线打工已完整完成', game.state.petState === 'idle')
  check(
    '超长离线打工获得完整收益',
    game.state.money - cappedWorkMoney > 150,
    `gain=${game.state.money - cappedWorkMoney}`
  )

  // --- 离线打工完成 ---
  game.state.health = 100 // 恢复健康，避免上一步保底值 20 触发生病门槛
  game.state.strengthFood = game.strengthMax()
  game.state.strengthDrink = game.strengthMax()
  game.state.feeling = 60
  game.state.mode = game.calMode()
  const ok = game.startWork('wenan') // 60 分钟
  check('重新开始打工', ok.ok)
  const moneyBeforeOffline = game.state.money
  game.state.workStartTs = Date.now() - 3 * 3600000
  game.state.lastSaveTs = Date.now() - 3 * 3600000 // 离开 3 小时
  game.applyOffline()
  check('离线打工已完成', game.state.petState === 'idle')
  check(
    '离线打工赚到钱',
    game.state.money > moneyBeforeOffline,
    `before=${moneyBeforeOffline} after=${game.state.money}`
  )

  // --- 存档往返 ---
  game.save()
  const raw = mod.__stubKv['vpet_save_v1']
  check('存档已写入', typeof raw === 'string' && raw.length > 0)
  const parsed = JSON.parse(raw)
  check('存档可解析且含金钱', typeof parsed.money === 'number')
  check('存档包含互动统计', typeof parsed.touchBodyCount === 'number')
  check('存档包含图库状态', typeof parsed.unlockedPhotos === 'object')

  // --- BlueOS 页面独立 bundle：返回旧页面时必须重新同步最新存档 ---
  game.reset()
  game.state.money = 200
  game.save()
  const pageAMod = await import('file://' + tmp + '?page=A')
  const pageBMod = await import('file://' + tmp + '?page=B')
  const pageA = pageAMod.default
  const pageB = pageBMod.default
  await new Promise((res) => pageA.ensureInit(res))
  await new Promise((res) => pageB.ensureInit(res))

  const pageBTouch = pageB.touchBody()
  const pageBUnlock = pageB.unlockPhoto('cry')
  const pageBFavorite = pageB.togglePhotoFavorite('cry')
  check(
    '独立页面可以写入互动和图库状态',
    pageBTouch.ok && pageBUnlock.ok && pageBFavorite.ok
  )
  check(
    '旧页面同步前仍是旧状态',
    pageA.state.touchBodyCount === 0 && !pageA.getPhotoView('cry').unlocked
  )

  await new Promise((res) => pageA.sync(res))
  check('返回页面同步互动次数', pageA.state.touchBodyCount === 1)
  check(
    '返回页面同步扣款和解锁',
    pageA.state.money === 120 && pageA.getPhotoView('cry').unlocked
  )
  check('返回页面同步收藏状态', pageA.getPhotoView('cry').favorite)

  let saveCallbackOk = false
  await new Promise((res) =>
    pageA.save(function (ok) {
      saveCallbackOk = ok
      res()
    })
  )
  check('保存完成回调可用于安全返回页面', saveCallbackOk)
  const afterPageASave = JSON.parse(mod.__stubKv['vpet_save_v1'])
  check(
    '同步后的旧页面不会覆盖新进度',
    afterPageASave.touchBodyCount === 1 &&
      afterPageASave.money === 120 &&
      !!afterPageASave.unlockedPhotos.cry &&
      afterPageASave.favoritePhotos.cry === true
  )

  // --- 旧存档迁移：缺失新字段时自动补齐，数组图库结构转对象 ---
  game._loadFrom(
    JSON.stringify({
      money: 88,
      lastSaveTs: Date.now(),
      unlockedPhotos: ['support'],
      favoritePhotos: ['support'],
    })
  )
  check('旧存档补齐互动计数', game.state.touchHeadCount === 0)
  check('旧图库数组迁移为对象', !!game.state.unlockedPhotos.support)
  check('旧收藏数组迁移为对象', game.state.favoritePhotos.support === true)

  // --- 损坏存档兜底 ---
  game.ready = false
  game._initStarted = false
  game._loadFrom('{{{bad json')
  check('损坏存档回退默认', game.state.money === 100 && game.state.level === 1)

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
} finally {
  fs.unlinkSync(tmp)
}
