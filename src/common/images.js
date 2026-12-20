/**
 * 图片映射：根据宠物会话状态(petState) + 健康状态(mode) + 交替帧标记 返回图片路径
 * 只在主屏渲染一个 <image> 节点，路径由本模块统一决定。
 */
const BASE = '/assets/images/pet/'

const IDLE = {
  Happy: [BASE + 'idle_happy.png', BASE + 'idle_happy_2.png'],
  Nomal: [BASE + 'idle_nomal_1.png', BASE + 'idle_nomal_2.png'],
  PoorCondition: [BASE + 'idle_poor.png', BASE + 'idle_poor_2.png'],
  Ill: [BASE + 'idle_ill.png', BASE + 'idle_ill_2.png'],
}

const TOUCH_HAPPY = [BASE + 'touch_happy.png', BASE + 'touch_happy_2.png']
const TOUCH_NOMAL = [BASE + 'touch_nomal.png', BASE + 'touch_nomal_2.png']
const TOUCH_BODY = [BASE + 'touch_body.png', BASE + 'touch_body_2.png']
const RAISE = [BASE + 'raise.png', BASE + 'raise_2.png']
const EAT = [BASE + 'eat_1.png', BASE + 'eat_2.png']
const SLEEP = [BASE + 'sleep_1.png', BASE + 'sleep_2.png']
const WORK = [BASE + 'work_1.png', BASE + 'work_2.png']
const WALK_LEFT = [
  BASE + 'walk_left_1.png',
  BASE + 'walk_left_2.png',
  BASE + 'walk_left_3.png',
]
const WALK_RIGHT = [
  BASE + 'walk_right_1.png',
  BASE + 'walk_right_2.png',
  BASE + 'walk_right_3.png',
]

const SPECIAL = {
  special_sit: [BASE + 'special_sit_1.png', BASE + 'special_sit_2.png'],
  special_yawn: [BASE + 'special_yawn_1.png', BASE + 'special_yawn_2.png'],
  special_bubbles: [
    BASE + 'special_bubbles_1.png',
    BASE + 'special_bubbles_2.png',
  ],
  special_meow: [BASE + 'special_meow_1.png', BASE + 'special_meow_2.png'],
}

function pick(frames, frame) {
  const value = Math.abs(Number(frame) || 0)
  return frames[value % frames.length]
}

export default {
  getMove(direction, frame) {
    return pick(direction === 'left' ? WALK_LEFT : WALK_RIGHT, frame)
  },

  /**
   * @param petState 'idle' | 'sleep' | 'work'
   * @param mode 'Happy' | 'Nomal' | 'PoorCondition' | 'Ill'
   * @param workGraph 'work' | 'study'（打工中时）
   * @param frame 低帧率动画序号
   * @param overlay 临时互动或特殊待机动作
   */
  get(petState, mode, workGraph, frame, overlay) {
    if (SPECIAL[overlay]) return pick(SPECIAL[overlay], frame)
    if (overlay === 'touch') {
      return pick(mode === 'Happy' ? TOUCH_HAPPY : TOUCH_NOMAL, frame)
    }
    if (overlay === 'body') return pick(TOUCH_BODY, frame)
    if (overlay === 'raise') return pick(RAISE, frame)
    if (overlay === 'eat') return pick(EAT, frame)
    if (overlay === 'drink') {
      return BASE + 'drink.png'
    }
    if (petState === 'sleep') return pick(SLEEP, frame)
    if (petState === 'work') {
      if (workGraph === 'study') return BASE + 'study.png'
      if (workGraph === 'play') return BASE + 'play.png'
      return pick(WORK, frame)
    }
    const frames = IDLE[mode] || IDLE.Nomal
    return pick(frames, frame)
  },
}
