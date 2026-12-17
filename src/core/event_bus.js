import { EventEmitter } from 'node:events';

export class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }

  publish(type, payload = {}) {
    const event = {
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.emit('event', event);
    this.emit(type, event);
    return event;
  }
}
