import { UUID, commandError, canonicalBoardInput } from './board-command.types';
import type { BoardSocket } from './boards.gateway';

// Runs inside the acknowledged handler, so malformed messages never use Nest's
// separate exception event and direct handler tests exercise the same boundary.
export function BoardMessage(event: string): MethodDecorator {
  return (_target, _name, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (
      data: unknown,
      client: BoardSocket,
    ) => Promise<unknown>;
    descriptor.value = async function (
      this: {
        inputFailure?(event: string, error: unknown, client: BoardSocket): void;
        messageResult?(result: unknown, client: BoardSocket): void;
        validateInput(
          event: string,
          data: unknown,
          client: BoardSocket,
        ): Promise<void>;
      },
      data: unknown,
      client: BoardSocket,
    ) {
      const input =
        typeof data === 'object' && data
          ? (data as Record<string, unknown>)
          : {};
      const correlation = () =>
        Object.fromEntries(
          ['boardId', 'joinRequestId', 'requestId']
            .filter(
              (key) => typeof input[key] === 'string' && UUID.test(input[key]),
            )
            .map((key) => [key, input[key]]),
        );
      try {
        await this.validateInput(event, data, client);
        const result: unknown = await original.call(
          this,
          canonicalBoardInput(data),
          client,
        );
        this.messageResult?.(result, client);
        if (
          result &&
          typeof result === 'object' &&
          'code' in result &&
          result.code === 'BOARD_NOT_FOUND'
        )
          return { ...correlation(), ...result };
        if (
          result &&
          typeof result === 'object' &&
          'ok' in result &&
          result.ok === true &&
          client.data.boardBinding?.lifecycleGeneration !== undefined
        )
          return {
            ...result,
            lifecycleGeneration: client.data.boardBinding.lifecycleGeneration,
          };
        return result;
      } catch (error) {
        this.inputFailure?.(event, error, client);
        return {
          ...commandError(
            error,
            typeof input.commandId === 'string' ? input.commandId : undefined,
          ),
          ...correlation(),
        };
      }
    };
    Object.defineProperty(descriptor.value, 'name', { value: original.name });
  };
}
