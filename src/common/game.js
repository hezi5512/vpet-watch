/**
 * 核心游戏逻辑（模块单例）—— 数值公式移植自 VPet 原版：
 *   VPet-Simulator.Core/Handle/GameSave.cs
 *   VPet-Simulator.Windows.Interface/GameSave_VPet.cs
 *   VPet-Simulator.Core/Display/MainLogic.cs  FunctionSpend()
 *
 * 时间模型：T = 实际经过分钟 × 0.2（原版 1 单位 = 5 分钟），
 * 全部基于真实时间差计算，免疫定时器漂移与切页丢 tick。
 */
import storage from '@blueos.storage.storage'
import FOODS from './foods.js'
import WORKS from './works.js'
import PHOTOS from './photos.js'

// ---------- 常量 ----------
const SAVE_KEY = 'vpet_save_v1'
const T_PER_MIN = 0.2 // 每分钟的 TimePass 单位
const ONLINE_DT_CAP_MIN = 2 // 在线单次 tick 最多按 2 分钟结算（更长的间隔交给离线结算）
const OFFLINE_CAP_MIN = 480 // 离线结算封顶 8 小时
const OFFLINE_CHUNK_MIN = 5 // 离线按 5 分钟块模拟
const OFFLINE_IDLE_RATE = 0.4 // 离线空闲衰减率 40%
const OFFLINE_HEALTH_FLOOR = 20 // 离线衰减健康下限
const SLEEP_DRAIN = 0.3 // 睡眠中饱食/口渴消耗倍率
const FOOD_COOLDOWN_HOURS = 4 // 单种食物吃腻冷却

function defaultState() {
  return {
    money: 100,
    exp: 0,
    level: 1,
    strength: 100,
    strengthFood: 100,
    strengthDrink: 100,
    feeling: 60,
    health: 100,
    likability: 0,
    likabilityMax: 100,
    mode: 'Nomal', // Happy | Nomal | PoorCondition | Ill（原版拼写）
    petState: 'idle', // idle | sleep | work
    workId: '',
    workStartTs: 0,
    workAccum: 0, // 本次打工累计收入（金钱或经验，取决于工作类型）
    foodCooldowns: {}, // foodId -> 冷却结束时间戳(ms)
    touchHeadCount: 0,
    touchBodyCount: 0,
    raiseCount: 0,
    feedCount: 0,
    sleepCount: 0,
    workCount: 0,
    studyCount: 0,
    playCount: 0,
    unlockedPhotos: { support: Date.now() }, // photoId -> 解锁时间戳
    favoritePhotos: {}, // photoId -> true
    lastInteractTs: Date.now(),
    lastTickTs: Date.now(),
    lastSaveTs: Date.now(),
    vibrate: true,
  }
}

const game = {
  state: defaultState(),
  ready: false,
  offlineSummary: null, // 离线结算摘要，主屏展示一次后置空
  _initQueue: [],
  _initStarted: false,

  // ---------- 派生属性 ----------
  strengthMax() {
    return 100 + Math.floor(Math.pow(this.state.level, 0.75) * 4)
  },
  feelingMax() {
    return 100 + Math.floor(Math.pow(this.state.level, 0.75) * 2)
  },
  levelUpNeed() {
    return 200 * this.state.level - 100
  },
  currentWork() {
    if (this.state.petState !== 'work') return null
    for (let i = 0; i < WORKS.length; i++) {
      if (WORKS[i].id === this.state.workId) return WORKS[i]
    }
    return null
  },

  // ---------- 初始化（防 storage 异步竞态；离线结算只跑一次） ----------
  ensureInit(cb) {
    if (this.ready) {
      cb && cb()
      return
    }
    if (cb) this._initQueue.push(cb)
    if (this._initStarted) return
    this._initStarted = true
    const self = this
    storage.get({
      key: SAVE_KEY,
      success(data) {
        self._loadFrom(data)
      },
      fail() {
        self._loadFrom(null)
      },
    })
  },

  /**
   * BlueOS 会为每个页面生成独立 bundle，共享模块并不共享同一个单例。
   * 页面重新显示时从 storage 拉取最新存档，但不重复执行离线结算。
   */
  sync(cb) {
    if (!this.ready) {
      this.ensureInit(cb)
      return
    }
    const self = this
    storage.get({
      key: SAVE_KEY,
      success(data) {
        const loaded = self._parseState(data)
        if (loaded) {
          const currentSaveTs = Number(self.state.lastSaveTs) || 0
          const loadedSaveTs = Number(loaded.lastSaveTs) || 0
          if (loadedSaveTs >= currentSaveTs) {
            self.state = loaded
            self.refreshPhotoUnlocks()
          }
        }
        cb && cb()
      },
      fail() {
        cb && cb()
      },
    })
  },

  _parseState(raw) {
    let loaded = null
    try {
      if (raw) loaded = JSON.parse(raw)
    } catch (e) {
      return null
    }
    if (!loaded || typeof loaded.money !== 'number') return null

    const def = defaultState()
    for (const k in def) {
      if (loaded[k] === undefined) loaded[k] = def[k]
    }
    // 兼容早期开发存档中可能出现的数组结构。
    if (Array.isArray(loaded.unlockedPhotos)) {
      const unlocked = {}
      for (let i = 0; i < loaded.unlockedPhotos.length; i++) {
        unlocked[loaded.unlockedPhotos[i]] = Date.now()
      }
      loaded.unlockedPhotos = unlocked
    }
    if (Array.isArray(loaded.favoritePhotos)) {
      const favorites = {}
      for (let i = 0; i < loaded.favoritePhotos.length; i++) {
        favorites[loaded.favoritePhotos[i]] = true
      }
      loaded.favoritePhotos = favorites
    }
    if (!loaded.unlockedPhotos || typeof loaded.unlockedPhotos !== 'object') {
      loaded.unlockedPhotos = { support: Date.now() }
    }
    if (!loaded.unlockedPhotos.support) loaded.unlockedPhotos.support = Date.now()
    if (!loaded.favoritePhotos || typeof loaded.favoritePhotos !== 'object') {
      loaded.favoritePhotos = {}
    }
    return loaded
  },

  _loadFrom(raw) {
    const loaded = this._parseState(raw)
    if (loaded) {
      this.state = loaded
      this.applyOffline()
      this.refreshPhotoUnlocks()
    } else {
      this.state = defaultState()
    }
    this.ready = true
    this.save()
    const q = this._initQueue
    this._initQueue = []
    for (let i = 0; i < q.length; i++) q[i]()
  },

  // ---------- 存档 ----------
  save(cb) {
    if (!this.ready) {
      cb && cb(false)
      return // 未加载完成时禁止写盘，防止覆盖真实存档
    }
    const s = this.state
    s.lastSaveTs = Date.now()
    // 1 位小数舍入防浮点漂移
    s.money = Math.round(s.money * 10) / 10
    s.exp = Math.round(s.exp * 10) / 10
    storage.set({
      key: SAVE_KEY,
      value: JSON.stringify(s),
      success() {
        cb && cb(true)
      },
      fail(data, code) {
        console.log('save failed', code)
        cb && cb(false)
      },
    })
  },

  reset() {
    this.state = defaultState()
    this.offlineSummary = null
    this.save()
  },

  // ---------- 状态机（原版 CalMode） ----------
  calMode() {
    const s = this.state
    const fmax = this.feelingMax()
    const feelingBonus = s.feeling >= 80 // 基于 GameSave.cs 的原意（GameSave_VPet 该处为上游 bug）
    let realhel = 60
    if (feelingBonus) realhel -= 12
    if (s.likability >= 80) realhel -= 12
    else if (s.likability >= 40) realhel -= 6
    if (s.health <= realhel / 2) return 'Ill'
    if (s.health <= realhel) return 'PoorCondition'
    let realfel = 0.9
    if (s.likability >= 80) realfel -= 0.2
    else if (s.likability >= 40) realfel -= 0.1
    const felps = s.feeling / fmax
    if (felps >= realfel) return 'Happy'
    if (felps <= realfel / 2) return 'PoorCondition'
    return 'Nomal'
  },

  // ---------- 钳制 + 下溢惩罚（原版 setter 逻辑） ----------
  _clampWithPenalty() {
    const s = this.state
    const smax = this.strengthMax()
    const fmax = this.feelingMax()
    if (s.strengthFood < 0) {
      s.health += s.strengthFood // 饥饿透支转健康伤害
      s.strengthFood = 0
    } else if (s.strengthFood > smax) s.strengthFood = smax
    if (s.strengthDrink < 0) {
      s.health += s.strengthDrink
      s.strengthDrink = 0
    } else if (s.strengthDrink > smax) s.strengthDrink = smax
    if (s.feeling < 0) {
      s.health += s.feeling / 2
      s.likability += s.feeling / 2
      s.feeling = 0
    } else if (s.feeling > fmax) s.feeling = fmax
    if (s.strength < 0) s.strength = 0
    else if (s.strength > smax) s.strength = smax
    if (s.likability > s.likabilityMax) {
      s.health += s.likability - s.likabilityMax // 好感溢出转健康
      s.likability = s.likabilityMax
    } else if (s.likability < 0) s.likability = 0
    if (s.health > 100) s.health = 100
    else if (s.health < 0) s.health = 0
    if (s.money < 0) s.money = 0
    if (s.exp < 0) s.exp = 0
  },

  _levelUpLoop() {
    const s = this.state
    while (s.exp >= this.levelUpNeed()) {
      s.exp -= this.levelUpNeed()
      s.level += 1
      s.likabilityMax += 10
    }
  },

  /**
   * 单步模拟（在线 tick 与离线块共用）
   * @param T TimePass 单位
   * @param rate 衰减折扣（离线空闲 0.4，其余 1）
   * @param opts { offline: bool, nowTs: 当前模拟时刻(ms) }
   */
  simStep(T, rate, opts) {
    const s = this.state
    const offline = !!(opts && opts.offline)
    const nowTs = (opts && opts.nowTs) || Date.now()
    const smax = this.strengthMax()
    const fmax = this.feelingMax()
    const sm25 = smax * 0.25
    const sm50 = smax * 0.5
    const sm75 = smax * 0.75
    const healthBefore = s.health
    // 随机数：离线取均值保证确定性
    const rnd13 = offline ? 2 : 1 + Math.floor(Math.random() * 2) // 1..2 -> 原版 Rnd.Next(1,3)
    const rnd01 = offline ? 0.5 : Math.random()
    T = T * rate

    if (s.petState === 'sleep') {
      // 睡眠：恢复体力，心情冻结，低消耗
      s.strength += 2 * T
      s.strengthFood -= T * SLEEP_DRAIN
      s.strengthDrink -= T * SLEEP_DRAIN
      if (s.strengthFood >= sm75) s.health += 2 * T
      if (!offline) s.lastInteractTs = nowTs // 睡眠中不积累"被冷落"时间
    } else if (s.petState === 'work') {
      const w = this.currentWork()
      if (!w) {
        s.petState = 'idle'
      } else {
        s.strengthFood -= w.foodCost * T
        s.strengthDrink -= w.drinkCost * T
        s.feeling -= w.feelingCost * T
        s.strength -= T
        const gain = T * w.moneyBase * 1.5 // 原版 (2*eff-0.5), eff=1
        s.workAccum += gain
        const elapsedMin = (nowTs - s.workStartTs) / 60000
        if (
          elapsedMin >= w.timeMin ||
          s.strengthFood <= 0 ||
          s.strengthDrink <= 0
        ) {
          this._finishWork(nowTs, true)
        }
      }
    } else {
      // 空闲：原版 Normal 分支
      let addhealth = -2
      if (s.strengthFood >= sm50) {
        s.strengthFood -= T
        s.strength += T
        if (s.strengthFood >= sm75) addhealth += rnd13
      } else if (s.strengthFood <= sm25) {
        s.health -= rnd01 * T
        addhealth -= 2
      }
      if (s.strengthDrink >= sm50) {
        s.strengthDrink -= T
        s.strength += T
        if (s.strengthDrink >= sm75) addhealth += rnd13
      } else if (s.strengthDrink <= sm25) {
        s.health -= rnd01 * T
        addhealth -= 2
      }
      if (addhealth > 0) s.health += addhealth * T
      s.strengthFood -= T
      s.strengthDrink -= T
      // freedrop 心情衰减：被冷落越久掉越快，有上限
      const idleMin = (nowTs - s.lastInteractTs) / 60000
      const freedrop =
        idleMin < 1 ? 0 : Math.min((Math.sqrt(idleMin) * T) / 4, fmax / 800)
      s.feeling -= freedrop
    }

    // 全状态通用（原版 FunctionSpend 尾段）
    s.exp += T
    if (s.feeling >= fmax * 0.75) {
      s.exp += 2 * T
      s.health += T
      if (s.feeling >= fmax * 0.9) s.likability += T
    } else if (s.feeling <= 25) {
      s.likability -= T
      s.exp -= T
    }
    if (s.strengthDrink <= sm25) s.exp -= T

    this._clampWithPenalty()
    // 离线保底：衰减不会把健康打到 20 以下（已低于则不再降）
    if (offline) {
      const floor = Math.min(healthBefore, OFFLINE_HEALTH_FLOOR)
      if (s.health < floor) s.health = floor
    }
    this._levelUpLoop()
    s.mode = this.calMode()
  },

  // ---------- 在线 tick（主屏定时器调用；间隔过长时分块补算） ----------
  tick() {
    if (!this.ready) return
    const now = Date.now()
    let dtMin = (now - this.state.lastTickTs) / 60000
    if (dtMin <= 0) {
      this.state.lastTickTs = now
      return
    }
    if (dtMin <= ONLINE_DT_CAP_MIN) {
      this.simStep(dtMin * T_PER_MIN, 1, { offline: false, nowTs: now })
    } else {
      // 应用保活但久未结算（如停留在其他页面）：按 5 分钟块补算，封顶同离线
      dtMin = Math.min(dtMin, OFFLINE_CAP_MIN)
      let simTs = now - dtMin * 60000
      while (dtMin > 0) {
        const chunk = Math.min(OFFLINE_CHUNK_MIN, dtMin)
        simTs += chunk * 60000
        this.simStep(chunk * T_PER_MIN, 1, { offline: true, nowTs: simTs })
        dtMin -= chunk
      }
    }
    this.state.lastTickTs = now
  },

  // ---------- 离线结算 ----------
  applyOffline() {
    const s = this.state
    const now = Date.now()
    let elapsedMin = (now - (s.lastSaveTs || now)) / 60000
    if (elapsedMin < 1) {
      s.lastTickTs = now
      return
    }
    const cappedMin = Math.min(elapsedMin, OFFLINE_CAP_MIN)
    const before = {
      money: s.money,
      exp: s.exp,
      food: s.strengthFood,
      drink: s.strengthDrink,
      feeling: s.feeling,
      health: s.health,
      level: s.level,
    }
    // 从最后一次保存开始模拟“最早的”封顶时段。若从 now-cappedMin
    // 开始，离线超过 8 小时时，已经进行中的工作会在首块就被判定完成，
    // 却只累计首块收益。
    let simTs = s.lastSaveTs || now
    let remaining = cappedMin
    while (remaining > 0) {
      const chunk = Math.min(OFFLINE_CHUNK_MIN, remaining)
      simTs += chunk * 60000
      const rate = s.petState === 'idle' ? OFFLINE_IDLE_RATE : 1
      this.simStep(chunk * T_PER_MIN, rate, { offline: true, nowTs: simTs })
      remaining -= chunk
    }
    s.lastTickTs = now
    this.offlineSummary = {
      awayMin: Math.round(elapsedMin),
      cappedMin: Math.round(cappedMin),
      moneyDiff: Math.round((s.money - before.money) * 10) / 10,
      expDiff: Math.round((s.exp - before.exp) * 10) / 10,
      foodDiff: Math.round(s.strengthFood - before.food),
      drinkDiff: Math.round(s.strengthDrink - before.drink),
      feelingDiff: Math.round(s.feeling - before.feeling),
      healthDiff: Math.round(s.health - before.health),
      levelDiff: s.level - before.level,
    }
  },

  // ---------- 交互 ----------
  /** 摸头/摸身：体力足够即可互动；满心情时仍计数但不再溢出。 */
  _touch(kind) {
    const s = this.state
    if (s.petState === 'sleep') return { ok: false, msg: '宠物在睡觉呢' }
    if (s.petState === 'work') return { ok: false, msg: '现在正忙着呢' }
    const fmax = this.feelingMax()
    if (s.strength < 10) return { ok: false, msg: '宠物太累了' }
    const feelingBefore = s.feeling
    s.strength -= 2
    s.feeling += 1
    if (kind === 'body') s.touchBodyCount += 1
    else s.touchHeadCount += 1
    s.lastInteractTs = Date.now()
    this._clampWithPenalty()
    s.mode = this.calMode()
    this.refreshPhotoUnlocks()
    this.save()
    const feelingGain = s.feeling - feelingBefore
    return {
      ok: true,
      msg: feelingGain > 0 ? '体力-2 心情+1' : '体力-2 心情已满',
      feelingGain: feelingGain,
    }
  },

  pet() {
    return this._touch('head')
  },

  touchBody() {
    return this._touch('body')
  },

  /** 抱起在原版中是显示/拖动动作，不改变养成数值。 */
  raise() {
    const s = this.state
    if (s.petState === 'sleep') return { ok: false, msg: '宠物在睡觉呢' }
    if (s.petState === 'work') return { ok: false, msg: '现在正忙着呢' }
    s.raiseCount += 1
    s.lastInteractTs = Date.now()
    this.refreshPhotoUnlocks()
    this.save()
    return { ok: true, msg: '抱起来啦！' }
  },

  /** 喂食：即时全额生效 + 吃腻冷却倍率（原版 max(0.5, 1-剩余小时²*0.02)） */
  feed(foodId) {
    const s = this.state
    if (s.petState === 'sleep') return { ok: false, msg: '宠物在睡觉呢' }
    let food = null
    for (let i = 0; i < FOODS.length; i++) {
      if (FOODS[i].id === foodId) food = FOODS[i]
    }
    if (!food) return { ok: false, msg: '没有这个食物' }
    if (food.id === 'taiyangxi') {
      if (s.health >= 60) return { ok: false, msg: '很健康，不用吃药' }
    }
    if (s.money < food.price) return { ok: false, msg: '金钱不足' }
    const now = Date.now()
    const cdEnd = s.foodCooldowns[foodId] || 0
    const hoursRemaining = Math.max(0, (cdEnd - now) / 3600000)
    const buff = Math.max(0.5, 1 - hoursRemaining * hoursRemaining * 0.02)
    s.money -= food.price
    s.exp += food.exp * buff
    s.strength += food.strength * buff
    s.strengthFood += food.food * buff
    s.strengthDrink += food.drink * buff
    s.feeling += food.feeling * buff
    s.health += food.health * buff
    s.likability += food.likability * buff
    s.foodCooldowns[foodId] = now + FOOD_COOLDOWN_HOURS * 3600000
    s.feedCount += 1
    s.lastInteractTs = now
    this._clampWithPenalty()
    this._levelUpLoop()
    s.mode = this.calMode()
    this.refreshPhotoUnlocks()
    this.save()
    return { ok: true, msg: '真好吃！', graph: food.graph }
  },

  /** 开始打工/学习 */
  startWork(workId, cb) {
    const s = this.state
    if (s.petState === 'work') return { ok: false, msg: '已经在打工了' }
    if (s.petState === 'sleep') return { ok: false, msg: '宠物在睡觉呢' }
    if (s.mode === 'Ill') return { ok: false, msg: '生病中无法打工' }
    let w = null
    for (let i = 0; i < WORKS.length; i++) {
      if (WORKS[i].id === workId) w = WORKS[i]
    }
    if (!w) return { ok: false, msg: '没有这个工作' }
    if (s.level < w.levelLimit) {
      return { ok: false, msg: '需要等级 Lv.' + w.levelLimit }
    }
    s.petState = 'work'
    s.workId = workId
    s.workStartTs = Date.now()
    s.workAccum = 0
    s.lastInteractTs = Date.now()
    this.save(cb)
    const actionText =
      w.type === 'Study' ? '学习' : w.type === 'Play' ? '玩耍' : '工作'
    return { ok: true, msg: '开始' + actionText + '！' }
  },

  /** 结算打工（natural=到时自动完成，按比例给完成奖励；手动提前结束同样按比例） */
  _finishWork(nowTs, natural) {
    const s = this.state
    const w = this.currentWork()
    if (!w) {
      s.petState = 'idle'
      return null
    }
    const elapsedMin = Math.min((nowTs - s.workStartTs) / 60000, w.timeMin)
    const progress = Math.max(0, Math.min(1, elapsedMin / w.timeMin))
    const bonus = s.workAccum * w.finishBonus * progress
    const total = s.workAccum + bonus
    if (w.type === 'Work') s.money += total
    else s.exp += total
    if (progress >= 0.1) {
      if (w.type === 'Study') s.studyCount += 1
      else if (w.type === 'Play') s.playCount += 1
      else s.workCount += 1
    }
    const result = {
      name: w.name,
      type: w.type,
      total: Math.round(total * 10) / 10,
      natural: !!natural,
    }
    s.petState = 'idle'
    s.workId = ''
    s.workAccum = 0
    s.workStartTs = 0
    this._clampWithPenalty()
    this._levelUpLoop()
    s.mode = this.calMode()
    this.refreshPhotoUnlocks()
    return result
  },

  /** 手动结束打工 */
  stopWork() {
    if (this.state.petState !== 'work') return { ok: false, msg: '没有在打工' }
    const r = this._finishWork(Date.now(), false)
    this.state.lastInteractTs = Date.now()
    this.save()
    if (!r) return { ok: false, msg: '没有在打工' }
    const unit = r.type === 'Work' ? '金钱' : '经验'
    return { ok: true, msg: '获得' + unit + ' ' + r.total }
  },

  /** 睡觉/唤醒切换 */
  toggleSleep() {
    const s = this.state
    if (s.petState === 'work') return { ok: false, msg: '打工中不能睡觉' }
    if (s.petState === 'sleep') {
      s.petState = 'idle'
      s.lastInteractTs = Date.now()
      this.save()
      return { ok: true, msg: '早上好！', sleeping: false }
    }
    s.petState = 'sleep'
    s.sleepCount += 1
    s.lastInteractTs = Date.now()
    this.refreshPhotoUnlocks()
    this.save()
    return { ok: true, msg: '晚安~', sleeping: true }
  },

  // ---------- 照片图库 ----------
  _findPhoto(photoId) {
    for (let i = 0; i < PHOTOS.length; i++) {
      if (PHOTOS[i].id === photoId) return PHOTOS[i]
    }
    return null
  },

  _photoConditionMet(photo) {
    if (!photo || !photo.condition) return true
    const current = Number(this.state[photo.condition.field]) || 0
    return current >= photo.condition.value
  },

  _photoConditionText(photo) {
    if (!photo || !photo.condition) return '初始解锁'
    const current = Number(this.state[photo.condition.field]) || 0
    return (
      photo.condition.label +
      ' ' +
      Math.min(current, photo.condition.value) +
      '/' +
      photo.condition.value
    )
  },

  refreshPhotoUnlocks() {
    const s = this.state
    let changed = false
    for (let i = 0; i < PHOTOS.length; i++) {
      const photo = PHOTOS[i]
      if (!s.unlockedPhotos[photo.id] && this._photoConditionMet(photo)) {
        s.unlockedPhotos[photo.id] = Date.now()
        changed = true
      }
    }
    return changed
  },

  getGallery() {
    this.refreshPhotoUnlocks()
    const result = []
    for (let i = 0; i < PHOTOS.length; i++) {
      const p = PHOTOS[i]
      const unlocked = !!this.state.unlockedPhotos[p.id]
      result.push({
        id: p.id,
        name: p.name,
        typeText: p.type === 'Illustration' ? '插图' : '小图',
        image: p.image,
        unlocked: unlocked,
        favorite: !!this.state.favoritePhotos[p.id],
        statusText: unlocked ? '已解锁' : this._photoConditionText(p),
      })
    }
    return result
  },

  getPhotoView(photoId) {
    this.refreshPhotoUnlocks()
    const p = this._findPhoto(photoId)
    if (!p) return null
    const unlockedAt = this.state.unlockedPhotos[p.id] || 0
    let unlockedDate = ''
    if (unlockedAt) {
      const d = new Date(unlockedAt)
      unlockedDate =
        d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
    }
    return {
      id: p.id,
      name: p.name,
      desc: p.desc,
      image: p.image,
      typeText: p.type === 'Illustration' ? '插图' : '小图',
      unlocked: !!unlockedAt,
      unlockedDate: unlockedDate,
      favorite: !!this.state.favoritePhotos[p.id],
      conditionText: this._photoConditionText(p),
      price: p.price,
      canBuy: p.price > 0 && this.state.money >= p.price,
    }
  },

  unlockPhoto(photoId) {
    const p = this._findPhoto(photoId)
    if (!p) return { ok: false, msg: '照片不存在' }
    if (this.state.unlockedPhotos[p.id]) {
      return { ok: false, msg: '照片已经解锁' }
    }
    if (this._photoConditionMet(p)) {
      this.state.unlockedPhotos[p.id] = Date.now()
      this.save()
      return { ok: true, msg: '照片已解锁' }
    }
    if (!p.price) return { ok: false, msg: '尚未满足解锁条件' }
    if (this.state.money < p.price) return { ok: false, msg: '金钱不足' }
    this.state.money -= p.price
    this.state.unlockedPhotos[p.id] = Date.now()
    this.save()
    return { ok: true, msg: '照片已解锁' }
  },

  togglePhotoFavorite(photoId) {
    if (!this.state.unlockedPhotos[photoId]) {
      return { ok: false, msg: '请先解锁照片' }
    }
    const favorite = !this.state.favoritePhotos[photoId]
    if (favorite) this.state.favoritePhotos[photoId] = true
    else delete this.state.favoritePhotos[photoId]
    this.save()
    return { ok: true, msg: favorite ? '已收藏' : '已取消收藏' }
  },

  // ---------- 视图数据（页面 refresh 用，全部扁平标量） ----------
  getView() {
    const s = this.state
    const smax = this.strengthMax()
    const fmax = this.feelingMax()
    const need = this.levelUpNeed()
    const w = this.currentWork()
    let workRemainMin = 0
    if (w) {
      workRemainMin = Math.max(
        0,
        Math.ceil(w.timeMin - (Date.now() - s.workStartTs) / 60000)
      )
    }
    const modeText = {
      Happy: '心情很好',
      Nomal: '普通',
      PoorCondition: '状态不佳',
      Ill: '生病了',
    }
    return {
      money: Math.floor(s.money),
      level: s.level,
      exp: Math.round(s.exp * 10) / 10,
      levelUpNeed: need,
      expPct: Math.min(100, Math.round((s.exp / need) * 100)),
      foodPct: Math.min(100, Math.round((s.strengthFood / smax) * 100)),
      drinkPct: Math.min(100, Math.round((s.strengthDrink / smax) * 100)),
      feelingPct: Math.min(100, Math.round((s.feeling / fmax) * 100)),
      strengthPct: Math.min(100, Math.round((s.strength / smax) * 100)),
      healthPct: Math.min(100, Math.round(s.health)),
      likabilityPct: Math.min(
        100,
        Math.round((s.likability / s.likabilityMax) * 100)
      ),
      food: Math.round(s.strengthFood),
      drink: Math.round(s.strengthDrink),
      feeling: Math.round(s.feeling),
      strength: Math.round(s.strength),
      health: Math.round(s.health),
      likability: Math.round(s.likability),
      likabilityMax: s.likabilityMax,
      strengthMax: smax,
      feelingMax: fmax,
      mode: s.mode,
      modeText: modeText[s.mode] || '普通',
      petState: s.petState,
      workGraph: w ? w.graph : '',
      workName: w ? w.name : '',
      workType: w ? w.type : '',
      workRemainMin: workRemainMin,
      workAccum: Math.round(s.workAccum * 10) / 10,
      vibrate: s.vibrate,
      touchHeadCount: s.touchHeadCount,
      touchBodyCount: s.touchBodyCount,
      raiseCount: s.raiseCount,
      feedCount: s.feedCount,
      sleepCount: s.sleepCount,
      workCount: s.workCount,
      studyCount: s.studyCount,
      playCount: s.playCount,
    }
  },
}

export default game
