import { serve } from '../runtime.js'
import { hashes } from '../utils/asset-hashes.js'
import { serializeError } from '../utils/format-value.js'

export function startWorker(load) {
  self.onmessage = async ({ data: { port, assets } }) => {
    self.onmessage = null
    const send = message => port.postMessage(message)
    const fatal = error => send({ type: 'fatal', message: serializeError(error).message })
    port.onmessageerror = () => fatal(new Error('Could not read the execution request.'))
    try {
      for (const [name, buffer] of Object.entries(assets)) {
        const hash = await crypto.subtle.digest('SHA-256', buffer)
        const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
        if (hex !== hashes[name]) throw new Error(`Incorrect ${name}. Reinstall Code Runner.`)
      }
      const receive = serve(await load(assets), send)
      port.onmessage = event => receive(event.data).catch(fatal)
    } catch (error) {
      fatal(error)
    }
  }
}
