import base64
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import get_current_vendor
from database import get_db
from models import StoredImage, Vendor

# Excluded from OpenAPI schema so MCP Gateway never exposes binary image routes as LLM tools
router = APIRouter(prefix="/api/images", tags=["Images"], include_in_schema=False)

ALLOWED_MIME_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
}
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB


class ImageUploadRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    content_type: str = Field(default="image/jpeg", max_length=100)
    data_base64: str = Field(..., min_length=16)


class ImageUploadResponse(BaseModel):
    id: int
    image_url: str
    filename: str
    content_type: str
    size_bytes: int


@router.post("/upload", response_model=ImageUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_product_image(
    payload: ImageUploadRequest,
    vendor: Vendor = Depends(get_current_vendor),
    db: AsyncSession = Depends(get_db),
):
    raw_b64 = payload.data_base64.strip()
    content_type = payload.content_type.strip().lower()

    # Support full data-URI strings like "data:image/png;base64,...."
    if raw_b64.startswith("data:") and "," in raw_b64:
        header, raw_b64 = raw_b64.split(",", 1)
        if ";" in header:
            inferred = header[5:].split(";", 1)[0].strip().lower()
            if inferred:
                content_type = inferred

    if content_type == "image/jpg":
        content_type = "image/jpeg"

    if content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported image format. Please upload JPG, PNG, WebP, or GIF.",
        )

    try:
        binary = base64.b64decode(raw_b64, validate=True)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image data.",
        )

    if not binary or len(binary) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image must be smaller than 5 MB.",
        )

    img = StoredImage(
        vendor_id=vendor.id,
        filename=payload.filename[:255],
        content_type=content_type,
        data=binary,
    )
    db.add(img)
    await db.commit()
    await db.refresh(img)

    return ImageUploadResponse(
        id=img.id,
        image_url=f"/api/images/{img.id}",
        filename=img.filename,
        content_type=img.content_type,
        size_bytes=len(binary),
    )


@router.get("/{image_id}")
async def get_stored_image(
    image_id: int,
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(StoredImage).where(StoredImage.id == image_id))
    img = res.scalar_one_or_none()
    if img is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image not found.")

    return Response(
        content=img.data,
        media_type=img.content_type,
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    )
