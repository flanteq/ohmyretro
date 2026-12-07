import { expect, test } from '@playwright/test';
import { aiFixture } from './r16-ai-summary-fixture';

async function coordinatePhoto(page, width, height) {
  const png = await page.evaluate(
    ([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(width, height);
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) {
          pixels.data.set([x % 256, y % 256, 150, 255], 4 * (y * width + x));
        }
      }
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    },
    [width, height],
  );
  return {
    name: 'coordinates.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  };
}

for (const language of ['ru', 'en']) {
  const wide = language === 'ru';
  test(`keyboard crop preserves the chosen pixels of a ${wide ? 'wide' : 'tall'} photo`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: wide ? 1440 : 320, height: 900 });
    const fixture = await aiFixture(page, {
      language,
      theme: wide ? 'light' : 'dark',
    });
    await page.goto('/profile');
    const file = await coordinatePhoto(
      page,
      wide ? 320 : 256,
      wide ? 256 : 320,
    );
    const upload = page.getByRole('button', {
      name: wide ? 'Загрузить фото' : 'Upload photo',
    });
    const dialog = page.getByRole('dialog', {
      name: wide ? 'Обрезать фотографию' : 'Crop photo',
    });
    const preview = dialog.getByRole('application', {
      name: wide ? 'Положение фотографии в кадре' : 'Photo position in frame',
    });
    const slider = dialog.getByRole('slider', {
      name: wide ? 'Масштаб' : 'Scale',
    });
    const open = async () => {
      const chooser = page.waitForEvent('filechooser');
      await upload.focus();
      await page.keyboard.press('Enter');
      await (await chooser).setFiles(file);
      await expect(preview).toBeFocused();
    };
    const center = () =>
      preview.evaluate((canvas) =>
        Array.from(canvas.getContext('2d').getImageData(128, 128, 1, 1).data),
      );
    const forward = wide ? 'ArrowRight' : 'ArrowDown';
    const backward = wide ? 'ArrowLeft' : 'ArrowUp';
    await open();
    await expect(preview).toHaveAccessibleDescription(/Shift/);
    await expect(preview).toHaveCSS('outline-style', 'solid');
    const original = wide ? [160, 128, 150, 255] : [128, 160, 150, 255];
    expect(await center()).toEqual(original);
    await page.keyboard.press(wide ? 'ArrowDown' : 'ArrowRight');
    expect(await center()).toEqual(original);
    await page.keyboard.press(forward);
    expect(await center()).toEqual(
      wide ? [159, 128, 150, 255] : [128, 159, 150, 255],
    );
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+' + forward);
    expect(await center()).toEqual([128, 128, 150, 255]);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+' + backward);
    expect(await center()).toEqual(
      wide ? [192, 128, 150, 255] : [128, 192, 150, 255],
    );

    await page.keyboard.press('Escape');
    const discard = page.locator('.confirmation-dialog');
    await discard
      .getByRole('button', {
        name: wide ? 'Не сохранять' : 'Discard changes',
        exact: true,
      })
      .press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(upload).toBeFocused();
    expect(fixture.avatarMutations).toHaveLength(0);

    await open();
    expect(await center()).toEqual(original);
    await page.keyboard.press('Tab');
    await expect(slider).toBeFocused();
    await page.keyboard.press('End');
    await expect(slider).toHaveValue('4');
    await page.keyboard.press('Shift+Tab');
    await expect(preview).toBeFocused();
    const zoomed = await center();
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowUp');
    expect(await center()).toEqual([zoomed[0] + 4, zoomed[1] + 4, 150, 255]);
    await page.screenshot({
      path: test.info().outputPath(`crop-${language}.png`),
    });

    // Sample the rendered frame at separated points, then decode the uploaded multipart PNG.
    const points = [
      [0, 0],
      [64, 32],
      [128, 128],
      [192, 224],
      [255, 255],
    ];
    const expected = await preview.evaluate(
      (canvas, points) =>
        points.map(([x, y]) =>
          Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data),
        ),
      points,
    );
    expect(expected.every((pixel) => pixel[3] === 255)).toBe(true);
    const request = page.waitForRequest(
      (req) =>
        req.method() === 'POST' &&
        new URL(req.url()).pathname === '/api/users/avatar',
    );
    await dialog
      .getByRole('button', { name: wide ? 'Сохранить' : 'Save', exact: true })
      .press('Enter');
    const sent = await request;
    const form = await new Response(sent.postDataBuffer(), {
      headers: { 'Content-Type': sent.headers()['content-type'] },
    }).formData();
    const avatar = form.get('avatar');
    expect(avatar.type).toBe('image/png');
    const png = Buffer.from(await avatar.arrayBuffer()).toString('base64');
    const actual = await page.evaluate(
      async ({ png, points }) => {
        const photo = new Image();
        photo.src = 'data:image/png;base64,' + png;
        await photo.decode();
        const canvas = document.createElement('canvas');
        canvas.width = photo.width;
        canvas.height = photo.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(photo, 0, 0);
        return {
          size: [photo.width, photo.height],
          pixels: points.map(([x, y]) =>
            Array.from(ctx.getImageData(x, y, 1, 1).data),
          ),
        };
      },
      { png, points },
    );
    expect(actual).toEqual({ size: [256, 256], pixels: expected });
    await expect(dialog).toHaveCount(0);
    await expect(upload).toBeFocused();
    expect(fixture.errors).toEqual([]);
  });
}
