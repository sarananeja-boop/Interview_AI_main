"""Reconcile profiles.persona_name and evaluations.high_risk_areas

Revision ID: a8c4e91f02b3
Revises: 637d3950f5b5
Create Date: 2026-12-02 14:45:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers
revision: str = "a8c4e91f02b3"
down_revision: Union[str, None] = "637d3950f5b5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _has_column(inspector, table_name: str, column_name: str) -> bool:
    cols = [c["name"] for c in inspector.get_columns(table_name)]
    return column_name in cols


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not _has_column(inspector, "profiles", "persona_name"):
        op.add_column("profiles", sa.Column("persona_name", sa.String(length=255), nullable=True))

    if not _has_column(inspector, "evaluations", "high_risk_areas"):
        op.add_column("evaluations", sa.Column("high_risk_areas", sa.Text(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if _has_column(inspector, "evaluations", "high_risk_areas"):
        op.drop_column("evaluations", "high_risk_areas")

    if _has_column(inspector, "profiles", "persona_name"):
        op.drop_column("profiles", "persona_name")
