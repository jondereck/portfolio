import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    const albums = await galleryService.listAlbums(actor.profile.id, true);
    return Response.json({ albums: albums.map(toMobileAlbum) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
