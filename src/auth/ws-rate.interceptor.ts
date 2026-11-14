import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { of } from 'rxjs';
import { RateLimiter } from './rate-limiter';
import { commandError } from '../boards/board-command.types';
import type { BoardSocket } from '../boards/boards.gateway';
@Injectable()
export class WsRateInterceptor implements NestInterceptor {
  constructor(private readonly rates: RateLimiter) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const socket = context.switchToWs().getClient<BoardSocket>();
    const data = context.switchToWs().getData<{ commandId?: string }>();
    const name = context.getHandler().name;
    try {
      this.rates.take('ingress', socket.id);
      if (name === 'handleProgress') this.rates.take('progress', socket.id);
      else if (['handleJoinBoard', 'handleSync'].includes(name))
        this.rates.take('join', socket.id);
      else if (name === 'handleEditHeartbeat')
        this.rates.take('heartbeat', socket.id);
      else if (name === 'handleEditCancel')
        this.rates.take('cancel', socket.id);
      else if (
        ['handleGrabCard', 'handleReleaseCard', 'handleEditStart'].includes(
          name,
        )
      )
        this.rates.take('drag', socket.id);
      return next.handle();
    } catch (error) {
      return of(commandError(error, data?.commandId));
    }
  }
}
