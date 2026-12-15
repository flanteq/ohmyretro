import { syntheticAiSummary, testConfig } from '../test/config-fixture';
import { unitSessions } from '../test/auth-fixture';
import { stub } from '../test/test-types';
import { FrontendController } from './frontend/frontend.controller';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';

describe('SPA board metadata API', () => {
  it('projects only public configuration and a server clock', () => {
    const config = testConfig({ app: { displayTimeZone: 'Europe/Berlin' } });
    const controller = new FrontendController(stub({}), unitSessions(), config);
    const projected = controller.config();
    expect(projected.features).toEqual({
      aiSummary: {
        enabled: false,
        personalProfiles: false,
        profileSharing: false,
      },
    });
    expect(projected.displayTimeZone).toBe('Europe/Berlin');
    expect(projected.serverTime).toEqual(expect.any(Number));
    expect(projected.aiAnalyticsAvailable).toBe(false);
    expect(projected.providers).toEqual({
      google: false,
      github: false,
      ldap: false,
    });
    expect(Object.keys(projected).sort()).toEqual([
      'aiAnalyticsAvailable',
      'basePath',
      'displayTimeZone',
      'features',
      'policies',
      'providers',
      'serverTime',
    ]);
    expect(JSON.stringify(projected)).not.toContain(config.auth.jwtSecret);
  });
  it('exposes only AI capability flags, never route or credential metadata', () => {
    const config = testConfig({ ai: { summary: syntheticAiSummary() } });
    const controller = new FrontendController(stub({}), unitSessions(), config);
    expect(controller.config().features).toEqual({
      aiSummary: {
        enabled: true,
        personalProfiles: true,
        profileSharing: true,
      },
    });
    expect(JSON.stringify(controller.config())).not.toMatch(
      /fixture-model|synthetic-system-key|llm.example.invalid|identityKey/,
    );
  });
  const user = {
    auth: { isAuthenticated: true, user: { sub: 'user' } },
  };
  it('requires authentication', async () => {
    const controller = new FrontendController(
      stub({}),
      unitSessions(),
      testConfig(),
    );
    await expect(controller.board('board', stub({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
  it('returns access requirements without the private board state', async () => {
    const controller = new FrontendController(
      stub({
        getBoardById: jest
          .fn()
          .mockResolvedValue({ id: 'board', name: 'Private', phase: 'voting' }),
        roleGet: jest.fn().mockResolvedValue(null),
      }),

      unitSessions(),
      testConfig(),
    );
    expect(await controller.board('board', stub(user))).toEqual({
      board: { id: 'board', name: 'Private' },
      needsAccess: true,
    });
  });
  it('handles a missing board', async () => {
    const controller = new FrontendController(
      stub({
        getBoardById: jest.fn().mockResolvedValue(null),
      }),

      unitSessions(),
      testConfig(),
    );
    await expect(
      controller.board('missing', stub(user)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
