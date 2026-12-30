// Campo de Treino: um mapa vazio para testar heróis e itens, sem placar. As regras ficam em
// campo.ts, o treino de alvos em drill.ts (adaptado do exemplo drill do Modlock, MIT,
// paralin/modlock), os comandos em comandos.ts, a linha dos ajustes na tela em hud.tsx e o
// autoteste com bots em probe.ts. /ajuda lista os comandos no jogo.
import { command, onDamage, onFrame, onStart, onWorld } from 'modlock'

import { damage, frame, world, state, warmup } from './campo'
import { COMMANDS, namesOf } from './comandos'
import { drawHud } from './hud'
import { Probe } from './probe'

let probe: Probe | undefined

let preset = ''
const retryAt = new Map<string, number>()
const started = new Set<string>()
onStart((args) => {
  preset = args.find((a) => a === 'mira' || a === 'movimento') ?? ''
  if (args.includes('probe')) probe = new Probe()
})
onWorld((map) => {
  started.clear()
  retryAt.clear()
  world(map)
})
onDamage((hit) => damage(hit))
onFrame((f) => {
  frame(f.timeSeconds)
  if (preset)
    for (const [key, p] of state.people) {
      if (started.has(key) || !p.seated || !p.player.pawn()) continue
      if ((retryAt.get(key) ?? 0) > f.timeSeconds) continue
      if (warmup(p.player, preset)) {
        retryAt.delete(key)
        started.add(key)
      } else retryAt.set(key, f.timeSeconds + 2)
    }
  drawHud()
  probe?.tick(f.timeSeconds)
})

for (const c of COMMANDS) for (const name of namesOf(c)) command(name, c.run)
